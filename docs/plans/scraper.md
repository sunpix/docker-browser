# Autonomous Scraper — Complete Plan

> Self-healing scraper system on FrontBrowser v3. Date: 2026-02-22

---

## Concept

**Problem**: Manual per-site script writing is expensive; scripts break silently when sites change.

**Solution — Three Phases**:

| Phase | Purpose | Cost | Frequency |
|-------|---------|------|-----------|
| 1: Strategy Generation | AI agent navigates URL, analyzes structure, generates reusable Playwright script + `validate()` function | ~$0.05–0.20 | One-time |
| 2: Strategy Execution | Run stored strategy; `llm.extract()` handles text→JSON (cached) | ~$0.001–0.01 (often $0 from cache) | Repeated |
| 3: Auto-Healing | On validation failure: quick-patch selectors (~$0.02) or full regeneration (~$0.10–0.20) | On-demand | On breakage |

**Design Principles**:
1. Execution cost ≈ zero AI — reruns use only cheap cached LLM for text extraction
2. Schema-driven — output schemas enable validation and healing detection
3. Single LLM tool — one `llm.extract()` for extraction/summarization/tagging, with response caching
4. Progressive healing — cheap selector patching first, full regen only if needed
5. Agent-written validation — custom `validate()` generated alongside strategy
6. Reuse existing infra — `scriptRunner`, `contentExtractor`, `sessionManager`, `modelRouter`
7. Tenant-isolated — each scraper runs in tenant's browser sandbox

---

## Architecture

```
Client ──► POST /scraper { url, prompt, schema? }    POST /scraper/:id/run
                    │                                        │
                    ▼                                        ▼
          ┌─────────────────────┐              ┌──────────────────────────┐
          │  PHASE 1: Generate  │              │  PHASE 2: Execute       │
          │  scraperAgent.ts    │              │  scriptRunner (existing) │
          │                     │              │  runs stored strategy    │
          │  Navigate → Observe │              │  with llm.extract()     │
          │  → Analyze → Gen   │              │         │                │
          │  → Test → Store    │              │         ▼                │
          │         │           │              │  Validate (3 layers)    │
          │         ▼           │              │  valid? → return JSON   │
          │  scraperStore.ts   │              │  invalid? → Phase 3     │
          │  (SQLite)          │              └──────────────────────────┘
          └─────────────────────┘
                                     PHASE 3: Auto-Heal
                                     ├─ Tier 1: Quick heal (patch selectors via LLM)
                                     └─ Tier 2: Full regeneration (re-run Phase 1)
```

### Strategy Generation Data Flow

1. **Navigate** — `page.goto(url)`, wait for networkidle
2. **Observe** — Get accessibility tree + markdown + links + URL patterns
3. **Analyze** — LLM identifies: page type, item selectors, pagination, detail link patterns, what needs LLM vs Playwright
4. **Explore** (optional) — Click detail page, analyze structure, go back, check pagination
5. **Generate** — LLM writes Playwright strategy with `llm.extract()` calls + `validate()` function
6. **Test & Validate** — Execute strategy, run `validate()` + schema check, fix if needed (max 3 tries)

### Strategy Execution Data Flow

```
POST /scraper/:id/run → Load strategy → scriptRunner.runScript()
  ├── page.goto(url)                          ← free
  ├── page.$$('.job-card')                    ← free (Playwright)
  ├── URL filter: /vacature/* only            ← free (JS)
  ├── openTab(url) × N (batches of 3-5)      ← parallel tabs
  │   ├── tab.getContent()                    ← free
  │   ├── llm.extract(md, schema)             ← cached, ~$0.0003/call
  │   └── tab.close()
  └── console.log(JSON.stringify({ data, errors, metadata }))
→ Run validate() on data (NOT on errors)
→ Schema validation on data
→ Return results or trigger healing
```

---

## `llm.extract()` — Single LLM Tool

One tool for extraction, summarization, tagging, classification — all via schema.

### Signature

```typescript
llm.extract(content: string, schema: object, instruction?: string): Promise<ExtractResult>

type ExtractResult =
  | { status: 'success'; data: any }
  | { status: 'error'; message: string }
```

**Errors are a feature**: when the LLM can't extract (e.g., "about us" page fed a job schema), it returns `{ status: 'error' }` instead of hallucinating. A run with 17 good items and 3 errors is a success.

### Caching

`SHA-256(content + schema + instruction)` → cache key. Cache hit = skip LLM entirely ($0). Stored in SQLite `llm_cache` table.

### Agent Guidelines for LLM Usage

1. Use Playwright selectors for simple reliable fields (`h1`, `.location`)
2. Use `llm.extract()` only for unstructured content or semantic tasks (summarize, tag, classify)
3. Combine multiple fields in ONE call (summary + tags + requirements in one schema)
4. Pass markdown/atree, not raw HTML
5. Prefer URL pattern filtering over LLM for link gathering
6. Use `openTab()` + `Promise.all()` for parallel detail page extraction (batches of 3-5)

### LLM Prompt

```
System: You are a data extraction assistant. Extract structured information from the
provided text according to the JSON schema below.

RULES:
- If extraction succeeds, return: {"status": "success", "data": { ...extracted fields... }}
- If the text does NOT contain the requested information, return:
  {"status": "error", "message": "brief explanation of why extraction failed"}
- Do not hallucinate or guess missing data — use null for missing optional fields
- Be precise with dates (ISO 8601 when possible)
- Return ONLY valid JSON, no explanation, no markdown fences

Schema for the "data" field:
{schema}
{instruction ? `\nAdditional instruction: ${instruction}` : ''}

User: {content}
```

Model: GPT-5 Nano ($0.05/$0.40 per M tokens). Temperature: 0.1.

### Implementation: `llmTools.ts`

```typescript
import { routeCompletion } from './modelRouter.js';
import { getCachedResponse, setCachedResponse } from './scraperStore.js';
import { createHash } from 'crypto';

interface LLMCallTracker {
  calls: number;
  cacheHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

type ExtractResult =
  | { status: 'success'; data: any }
  | { status: 'error'; message: string };

export function createLLMTools(tenantId: string) {
  const tracker: LLMCallTracker = { calls: 0, cacheHits: 0, totalInputTokens: 0, totalOutputTokens: 0 };

  const tools = {
    async extract(content: string, schema: object, instruction?: string): Promise<ExtractResult> {
      const truncated = content.slice(0, 15000);
      const cacheKey = createHash('sha256')
        .update(truncated + JSON.stringify(schema) + (instruction || ''))
        .digest('hex');

      const cached = getCachedResponse(cacheKey);
      if (cached) { tracker.cacheHits++; return cached; }

      const result = await routeCompletion({
        task: 'content-extraction',
        messages: [
          { role: 'system', content: buildSystemPrompt(schema, instruction) },
          { role: 'user', content: truncated },
        ],
        maxTokens: 4096,
        temperature: 0.1,
      });

      tracker.calls++;
      if (result.usage) {
        tracker.totalInputTokens += result.usage.promptTokens;
        tracker.totalOutputTokens += result.usage.completionTokens;
      }

      const parsed = parseJSON(result.content);
      const normalized: ExtractResult =
        parsed.status === 'error' ? { status: 'error', message: parsed.message || 'Extraction failed' } :
        parsed.status === 'success' ? { status: 'success', data: parsed.data } :
        { status: 'success', data: parsed }; // raw data without wrapper

      setCachedResponse(cacheKey, normalized, {
        contentPreview: truncated.slice(0, 200),
        schemaPreview: JSON.stringify(schema).slice(0, 200),
        model: result.model,
        inputTokens: result.usage?.promptTokens || 0,
        outputTokens: result.usage?.completionTokens || 0,
      });

      return normalized;
    },
  };

  return { tools, tracker };
}

function parseJSON(text: string): any {
  const cleaned = text.replace(/^```(?:json)?\s*\n?/m, '').replace(/\n?```\s*$/m, '').trim();
  try { return JSON.parse(cleaned); }
  catch { const m = cleaned.match(/[\[{][\s\S]*[\]}]/); if (m) return JSON.parse(m[0]); throw new Error('Failed to parse LLM JSON'); }
}
```

### Integration with `scriptRunner.ts`

```typescript
import { createLLMTools } from './llmTools.js';

// Inside runScript():
const { tools: llmTools, tracker: llmTracker } = createLLMTools(tenantId);

// openTab() — new tabs get same custom page methods as main page
const openPages: Page[] = [];
async function openTab(url?: string): Promise<WrappedPage> {
  const newPage = await context.newPage();
  const wrapped = wrapPage(newPage, customPageMethods); // same methods as main page
  openPages.push(newPage);
  if (url) await wrapped.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  return wrapped;
}

const sandbox = {
  page: pageWrapper,
  openTab,                // new tabs with getContent() etc.
  llm: llmTools,          // { extract: Function }
  console: sandboxConsole,
  getContent,
  setTimeout, clearTimeout, URL, JSON, Object, Array, Map, Set, Date, Math, RegExp, Promise,
};

// Cleanup after script:
for (const p of openPages) await p.close().catch(() => {});

// Return enriched result:
return { output, error, duration, llmCalls: llmTracker.calls, cacheHits: llmTracker.cacheHits,
  llmTokens: { input: llmTracker.totalInputTokens, output: llmTracker.totalOutputTokens } };
```

---

## Auto-Healing

### What Triggers Healing (Data Problems Only)

| Trigger Healing | Do NOT Trigger |
|-----------------|----------------|
| `data` is empty (zero items) | Some `llm.extract()` returned `{ status: 'error' }` |
| Strategy threw an exception | 3/20 pages had errors (17 good = success) |
| Data items don't match schema | Item count slightly different from last run |
| All extract calls returned errors | |
| Items < 10% of last success AND ≤ 1 item | |

### Three Validation Layers

1. **Agent-written `validate(output)`** — checks data quality (not error count)
   - Returns `{ valid: boolean, issues: Array<{ type: string, message: string }> }`
   - Checks: data array exists, not empty, items have expected fields, data looks reasonable
   - Does NOT check `output.errors` (those are informational)

2. **Schema validation** — checks data structure against stored JSON Schema

3. **Historical comparison** (warnings only) — count anomalies vs previous successful runs
   - Items < 10% of last success AND ≤ 1 → heal
   - Items < 30% → warning only
   - Items > 300% → warning only

**Flow**: Layer 1 or 2 invalid → trigger healing. Layer 3 dramatic drop + empty → heal. Otherwise → return results.

### Two-Tier Healing

**Tier 1: Quick Heal** (~$0.02) — LLM patches broken selectors using current atree + markdown vs stored fingerprint. Model: GPT-4o-mini / Haiku.

**Tier 2: Full Regeneration** (~$0.10–0.20) — Re-run Phase 1 from scratch with original prompt/schema. New `strategy_id` assigned.

### Healing Limits

```typescript
const HEALING_LIMITS = {
  maxQuickHealAttempts: 2,     // per failure event
  maxFullRegenAttempts: 1,     // per failure event
  maxTotalHeals: 10,           // lifetime per scraper
  cooldownMinutes: 60,         // min time between heals
  markBrokenAfter: 3,          // consecutive failed heals → 'broken' status
};
```

Broken scrapers return `{ status: "broken" }` immediately. Fix via `PUT /scraper/:id/strategy` or recreate.

### Page Fingerprinting

```typescript
interface PageFingerprint {
  url: string;
  title: string;
  headingStructure: string[];     // ['h1:Jobs', 'h2:Engineering', ...]
  interactiveElementCount: number;
  linkCount: number;
  formCount: number;
  listPatterns: { selector: string; count: number; sampleText: string }[];
  structuralHash: string;         // SHA-256 for quick comparison
}
```

---

## Strategy Generation Agent

Fixed sequence of 4-6 LLM calls (not open-ended ReAct loop). Predictable cost, faster, more reliable.

1. **Observe call**: page atree + markdown + links → LLM analysis
2. **Explore call** (optional): navigate detail page, observe, go back
3. **Generate call**: analysis + observations → strategy + validate()
4. **Fix call** (if test fails): strategy + error → fixed strategy (max 3 attempts)

### SSE Events During Generation

```
event: status   — { phase, message }              (progress updates)
event: thought  — { phase, message, emotion }     (agent reasoning, visible to user)
event: complete — { scraper_id, strategy_id, ... }
event: error    — { message }
```

Emotions: `curious`, `confident`, `focused`, `confused`, `hopeful`, `satisfied`, `concerned`, `determined`, `surprised`

### System Prompt (Key Sections)

Available sandbox globals: `page` (Playwright), `openTab(url?)` (parallel tabs with same page methods), `llm.extract(content, schema, instruction?)`, `console.log()`, `page.getContent({ format, scope })`.

Strategy generation rules:
- Playwright for simple selectors, `llm.extract()` only for unstructured/semantic content
- Combine fields in one `llm.extract()` call
- URL pattern filtering over LLM for links
- `openTab()` + `Promise.all()` for parallel detail extraction (batches of 3-5)
- Output via `console.log(JSON.stringify({ data, errors, metadata }))`
- Wrap detail page visits in try/catch; collect `{ status: 'error' }` responses but continue
- Generate `validate(output)` returning `{ valid: boolean, issues: [...] }`

---

## Database Schema

```sql
CREATE TABLE scrapers (
  id TEXT PRIMARY KEY,                  -- 'scr_' + crypto random
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  prompt TEXT NOT NULL,
  strategy_id TEXT NOT NULL,            -- 'str_' + crypto random
  strategy TEXT NOT NULL,               -- generated Playwright script
  validate_fn TEXT,                     -- agent-written validation function (JS)
  output_schema TEXT,                   -- JSON Schema for expected output
  schema_hash TEXT,                     -- SHA-256(url + prompt + schema) for dedup
  page_fingerprint TEXT,                -- structural fingerprint for change detection
  config TEXT,                          -- JSON: { maxPages, timeout, vpn, ... }
  status TEXT NOT NULL DEFAULT 'active',-- active | healing | broken | disabled
  heal_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_success_at INTEGER,
  UNIQUE(tenant_id, schema_hash)
);

CREATE TABLE strategy_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scraper_id TEXT NOT NULL REFERENCES scrapers(id),
  strategy_id TEXT NOT NULL,
  strategy TEXT NOT NULL,
  validate_fn TEXT,
  reason TEXT,                          -- created | healed | manual_edit
  created_at INTEGER NOT NULL
);

CREATE TABLE scraper_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scraper_id TEXT NOT NULL REFERENCES scrapers(id),
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL,                 -- success | failed | healed | healing
  item_count INTEGER,
  output TEXT,                          -- JSON
  error TEXT,
  validation_issues TEXT,               -- JSON array
  duration_ms INTEGER,
  llm_calls INTEGER DEFAULT 0,
  cache_hits INTEGER DEFAULT 0,
  llm_cost_usd REAL DEFAULT 0,
  healed INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE llm_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cache_key TEXT UNIQUE NOT NULL,       -- SHA-256(content + schema + instruction)
  content_preview TEXT,
  schema_preview TEXT,
  response TEXT NOT NULL,               -- cached JSON response
  model TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  hit_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_hit_at INTEGER
);

CREATE INDEX idx_scraper_runs_scraper ON scraper_runs(scraper_id, created_at DESC);
CREATE INDEX idx_scrapers_tenant ON scrapers(tenant_id);
CREATE INDEX idx_llm_cache_key ON llm_cache(cache_key);
CREATE INDEX idx_llm_cache_hits ON llm_cache(hit_count DESC);
```

---

## API Endpoints

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/scraper` | POST | Tenant | Create scraper (SSE stream for progress) |
| `/scraper` | GET | Tenant | List tenant's scrapers |
| `/scraper/:id` | GET | Tenant | Scraper details + metrics + recent runs |
| `/scraper/:id` | DELETE | Tenant | Delete scraper + cascade |
| `/scraper/:id/run` | POST | Tenant | Execute strategy (Phase 2) |
| `/scraper/:id/heal` | POST | Tenant | Force re-heal |
| `/scraper/:id/strategy` | GET | Tenant | View strategy code |
| `/scraper/:id/strategy` | PUT | Tenant | Edit strategy (saves to history) |
| `/scraper/:id/strategy/history` | GET | Tenant | Version history |
| `/scraper/:id/runs` | GET | Tenant | Run history |
| `/admin/scraper/cache` | GET | Admin | View LLM cache |
| `/admin/scraper/cache/:id` | DELETE | Admin | Delete cache entry |
| `/admin/scraper/cache` | DELETE | Admin | Clear all cache |

### Identity & Uniqueness

- IDs: `scr_` / `str_` + `crypto.randomBytes(10).toString('base64url')`
- Unique constraint: `(tenant_id, schema_hash)` where `schema_hash = SHA-256(url + prompt + schema)`
- POST with same url+prompt+schema returns existing scraper

### Key Request/Response Examples

**Create** (`POST /scraper`, `Accept: text/event-stream`):
```json
{ "url": "https://company.com/careers",
  "prompt": "Extract all job vacancies with title, location, requirements, 2-paragraph summary, and tags",
  "name": "TechCorp Careers",
  "schema": { "type": "object", "properties": { "jobs": { "type": "array", "items": { ... } } }, "required": ["jobs"] },
  "config": { "maxPages": 5, "timeout": 120000, "vpn": "nl-ams-wg-003" } }
```
Returns SSE stream: `status` → `thought` (with emotion) → `complete` with `{ scraper_id, strategy_id, items_found, test_output }`

**Run** (`POST /scraper/:id/run`):
```json
{ "status": "success",
  "data": { "jobs": [...] },
  "errors": [{ "url": ".../about-us", "source": "llm.extract", "message": "This is an about page" }],
  "metadata": { "total_items": 12, "total_errors": 2, "pages_scraped": 3, "duration_ms": 45000,
                "llm_calls": 14, "cache_hits": 3, "estimated_cost_usd": 0.003 } }
```
Errors are **informational** (LLM correctly rejected non-matching pages), not a run failure.

**Healed run**: `{ "status": "healed", "healing": { "tier": "quick", "reason": "...", "new_strategy_id": "..." }, ... }`

**Broken**: `{ "status": "broken", "data": null, "error": "Strategy is broken, requires manual fix", "validation_issues": [...] }`

---

## Implementation Plan

### Phase 1: LLM Tool + Extended Script Runner

| File | New/Mod | Description |
|------|---------|-------------|
| `services/llmTools.ts` | New | `createLLMTools(tenantId)` → `{ tools: { extract }, tracker }` |
| `services/modelRouter.ts` | New | Multi-provider LLM abstraction, route by task type |
| `services/scriptRunner.ts` | Mod | Inject `llm` + `openTab` into sandbox, return LLM metrics |

### Phase 2: Storage + Validation

| File | New/Mod | Description |
|------|---------|-------------|
| `services/scraperStore.ts` | New | SQLite CRUD for scrapers, strategies, runs, LLM cache |
| `services/outputValidator.ts` | New | Schema validation + agent-written validate() runner + history comparison |
| `services/config.ts` | Mod | Add scraper env vars |
| `services/types.ts` | Mod | Add scraper type definitions |

### Phase 3: Strategy Generation Agent

| File | New/Mod | Description |
|------|---------|-------------|
| `services/scraperAgent.ts` | New | Fixed-step workflow (4-6 LLM calls), SSE events, schema inference |

### Phase 4: API Endpoints

| File | New/Mod | Description |
|------|---------|-------------|
| `routes/scraper.ts` | New | All `/scraper/*` + `/admin/scraper/*` handlers |
| `services/cdpProxy.ts` | Mod | Register scraper routes |

### Phase 5: Auto-Healing

| File | New/Mod | Description |
|------|---------|-------------|
| `services/scraperHealer.ts` | New | Fingerprinting, tier 1/2 healing, limits, broken status |
| `routes/scraper.ts` | Mod | Wire healing into run flow |

### Phase 6: Admin Dashboard

| File | New/Mod | Description |
|------|---------|-------------|
| `public/scraper.html` | New | Create form, strategy list/editor, run viewer, cache manager, metrics |

**Estimated total new code**: ~2,300 lines

### Dependency Graph

```
Phase 1 (llmTools, modelRouter, scriptRunner) ─┐
Phase 2 (scraperStore, outputValidator)         ─┤
                                                 ├─► Phase 3 (scraperAgent)
                                                       └─► Phase 4 (routes)
                                                             └─► Phase 5 (healer)
                                                                   └─► Phase 6 (dashboard)
```

### Configuration

```env
SCRAPER_MAX_PAGES=5              # max pages per run
SCRAPER_TIMEOUT=120000           # strategy execution timeout (ms)
SCRAPER_HEAL_COOLDOWN=60         # minutes between heal attempts
SCRAPER_MAX_HEALS=10             # max lifetime heals per scraper
SCRAPER_MAX_CONCURRENT=3         # max concurrent runs per tenant
AGENT_MODEL_AGENT_REASONING=gpt-4o          # strategy generation
AGENT_MODEL_CONTENT_EXTRACTION=gpt-5-nano   # llm.extract()
AGENT_MODEL_CODE_GENERATION=gpt-4o          # strategy code gen
```

### Risk Mitigation

| Risk | Mitigation |
|------|------------|
| Dangerous generated strategy | Existing sandbox (no fs/net/process) |
| Bad LLM JSON | `parseJSON()` with fallback regex + status wrapper |
| Healing cost spiral | Cooldown + max attempts + broken state |
| Cheap model too dumb | Start GPT-5 Nano, fall back to GPT-4o-mini |
| Site blocks scraper | Stealth extensions + VPN |
| Pagination infinite loop | `maxPages` limit + URL dedup |
| LLM cache unbounded | TTL + admin purge endpoint |

---

## Example Generated Strategy

```javascript
// Strategy: TechCorp Careers | URL pattern: /careers/{slug}
const MAX_PAGES = 5, BASE_URL = 'https://techcorp.com/careers';
const items = [], errors = [];

await page.goto(BASE_URL);
await page.waitForLoadState('networkidle');

let pageNum = 0;
while (pageNum < MAX_PAGES) {
  pageNum++;
  const jobLinks = await page.evaluate(() =>
    Array.from(document.querySelectorAll('a[href]'))
      .map(a => ({ url: a.href, text: a.textContent?.trim() }))
      .filter(l => /\/careers\/[^/]+$/.test(new URL(l.url).pathname))
      .filter(l => l.text && l.text.length > 3)
  );
  if (jobLinks.length === 0) break;

  for (let i = 0; i < jobLinks.length; i += 4) {
    const batch = jobLinks.slice(i, i + 4);
    const results = await Promise.all(batch.map(async ({ url }) => {
      try {
        const tab = await openTab(url);
        const title = await tab.textContent('h1').catch(() => null);
        const location = await tab.$eval('.job-location', el => el.textContent.trim()).catch(() => null);
        const md = await tab.getContent({ format: 'markdown', scope: 'article' });
        const result = await llm.extract(md.content, {
          type: 'object',
          properties: {
            company: { type: 'string' },
            salary: { type: 'string', description: 'Salary range if mentioned' },
            type: { type: 'string', enum: ['Full-time', 'Part-time', 'Contract', 'Internship'] },
            requirements: { type: 'array', items: { type: 'string' } },
            summary: { type: 'string', description: 'Exactly 2 paragraphs' },
            tags: { type: 'array', items: { type: 'string' }, description: '5-8 relevant tags' },
            posted_date: { type: 'string', description: 'ISO 8601 date if found' },
          },
        });
        await tab.close();
        if (result.status === 'error') return { type: 'error', url, source: 'llm.extract', message: result.message };
        return { type: 'success', data: { title: title || result.data.title, location, ...result.data, url } };
      } catch (err) { return { type: 'error', url, source: 'navigation', message: err.message }; }
    }));
    for (const r of results) { r.type === 'success' ? items.push(r.data) : errors.push(r); }
  }

  const nextBtn = await page.$('a.pagination-next, a[rel="next"]');
  if (!nextBtn) break;
  await nextBtn.click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);
}

console.log(JSON.stringify({
  data: { jobs: items }, errors,
  metadata: { url: BASE_URL, scraped_at: new Date().toISOString(),
    total_items: items.length, total_errors: errors.length, pages_scraped: pageNum },
}));
```

**Corresponding validate():**
```javascript
function validate(output) {
  const issues = [];
  if (!output.data?.jobs || !Array.isArray(output.data.jobs)) {
    issues.push({ type: 'missing_data', message: 'No data.jobs array' });
    return { valid: false, issues };
  }
  if (output.data.jobs.length === 0) {
    issues.push({ type: 'empty_results', message: 'data.jobs is empty' });
    return { valid: false, issues };
  }
  const withTitle = output.data.jobs.filter(j => j.title && typeof j.title === 'string');
  if (withTitle.length < output.data.jobs.length * 0.5) {
    issues.push({ type: 'data_quality', message: `Only ${withTitle.length}/${output.data.jobs.length} have a title` });
    return { valid: false, issues };
  }
  // NOTE: output.errors is NOT checked — errors are informational (correct LLM rejections)
  return { valid: true, issues };
}
```

## Related Research

- [Agent Architecture Patterns](../research/agents/02-architecture-patterns.md)
- [Browser Agent Analysis](../research/agents/03-browser-agents-analysis.md)
- [Model Routing & Cost](../research/agents/04-model-routing-cost.md)
- [Tool Design](../research/agents/05-tool-design-browser.md)
- [FrontBrowser Integration](../research/agents/06-frontbrowser-integration.md)
- [Chrome Extension Research](../research/claude-code-chrome-plugin/research/)
