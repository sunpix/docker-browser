# Autonomous Scraper — Plan v2 (Agent-Powered)

> Self-healing scraper built on top of the browser agent. Date: 2026-02-23

---

## Context

FrontBrowser already provides per-tenant browser automation via Playwright scripts (`/run`) and an autonomous browser agent (`/agent`). Both work well for one-off tasks, but recurring data extraction from the same sites is wasteful — each run costs the same as the first, scripts break silently when sites change, and there's no memory of what worked before.

The scraper system solves this by introducing a **generate-once, run-cheaply, self-heal** lifecycle:

1. **First visit**: The browser agent (which already knows how to navigate, observe via accessibility tree, click, and extract content) explores a target URL and generates a reusable Playwright strategy script
2. **Subsequent runs**: The stored strategy runs directly via `scriptRunner` with near-zero AI cost (only cheap cached `llm.extract()` calls for unstructured content)
3. **When things break**: Validation detects failures, and the agent is called again with the broken strategy + current page state to fix it

This builds directly on the agent infrastructure (`agentLoop`, `agentTools`, `snapshotBuilder`, `agentStore`) rather than duplicating it. The scraper is essentially a managed wrapper around agent tasks + script execution + validation + persistence.

The system also includes a dedicated `/scraper` frontend page (alongside `/` and `/agent`) with VNC viewer, scraper management, strategy editing, and run history.

---

## Concept

**Problem**: Manual per-site LLM/agent usage is expensive; scripts break silently when sites change.

**Solution — Three Phases**:

| Phase | Purpose | How | Cost |
|-------|---------|-----|------|
| 1: Strategy Generation | Agent explores URL, analyzes structure, generates Playwright strategy | `runAgentTask()` with scraper system prompt | ~$0.05–0.20 |
| 2: Strategy Execution | Run stored strategy; `llm.extract()` handles text→JSON (cached) | `scriptRunner` with LLM sandbox tools | ~$0.001–0.01 |
| 3: Auto-Healing | On validation failure: agent fixes the strategy | `runAgentTask()` with healing prompt + context | ~$0.02–0.20 |

**Design Principles**:
1. **Agent-first** — Strategy generation and healing use the existing browser agent (not a custom workflow)
2. **Execution cost ≈ zero AI** — Reruns use only cheap cached LLM for text extraction
3. **Schema-driven** — Output schemas enable validation and healing detection
4. **Single LLM tool** — One `llm.extract()` for extraction/summarization/tagging, with response caching
5. **Reuse existing infra** — `agentLoop`, `agentTools`, `agentStore`, `scriptRunner`, `contentExtractor`, `snapshotBuilder`
6. **Tenant-isolated** — Each scraper runs in tenant's browser sandbox

---

## Architecture

```
Client ──► POST /scraper { url, prompt, schema? }    POST /scraper/:id/run
                    │                                        │
                    ▼                                        ▼
          ┌─────────────────────┐              ┌──────────────────────────┐
          │  PHASE 1: Generate  │              │  PHASE 2: Execute       │
          │                     │              │  scriptRunner (existing) │
          │  runAgentTask() ◄───┤              │  + llm.extract() (new)  │
          │  with scraper       │              │  runs stored strategy    │
          │  system prompt      │              │         │                │
          │         │           │              │         ▼                │
          │  Agent uses:        │              │  Validate (3 layers)    │
          │  - snapshot()       │              │  valid? → return JSON   │
          │  - navigate()       │              │  invalid? → Phase 3     │
          │  - click()          │              └──────────────────────────┘
          │  - extract_content()│
          │  - done(strategy)   │                 PHASE 3: Auto-Heal
          │         │           │                 runAgentTask() with:
          │         ▼           │                 - current page snapshot
          │  scraperStore.ts    │                 - broken strategy
          │  (SQLite)           │                 - validation errors
          └─────────────────────┘                 - original prompt
```

### What's Reused from the Agent

| Component | What it provides |
|-----------|-----------------|
| `agentLoop.ts` | AI SDK `generateText()` + `stopWhen`, multi-model, cost tracking, abort, SSE events |
| `agentTools.ts` | `snapshot()` (a11y tree with refs), `navigate()`, `click()`, `type()`, `scroll()`, `extract_content()`, `think()`, `done()` |
| `agentStore.ts` | SQLite persistence for strategy gen tasks, step history |
| `routes/agent.ts` | SSE streaming pattern (`/agent/stream/:id`), status, abort |
| `snapshotBuilder.ts` | 11-step a11y tree pipeline — the agent's "eyes" for page analysis |
| `contentExtractor.ts` | Markdown/HTML/JSON/links extraction |
| `config.ts` | Model config, rate limits |

### What's New

| Component | Purpose |
|-----------|---------|
| `scraperStore.ts` | SQLite CRUD for scrapers, strategies, runs, LLM cache |
| `llmTools.ts` | `llm.extract()` with SHA-256 caching for Phase 2 execution |
| `outputValidator.ts` | Schema validation + agent-written `validate()` runner + history comparison |
| `routes/scraper.ts` | All `/scraper/*` endpoints |
| `agentLoop.ts` (mod) | Add optional `systemPrompt` field to `RunAgentOptions` |
| `scriptRunner.ts` (mod) | Inject `llm` + `openTab` into sandbox, return LLM metrics |

---

## Phase 1: Strategy Generation (via Agent)

The agent already has all the browser tools needed to explore a website and understand its structure. Instead of building a custom `scraperAgent.ts` with a fixed 4-6 step workflow, we give `runAgentTask()` a specialized scraper system prompt.

### Agent Enhancement

Add optional `systemPrompt` to `RunAgentOptions`:

```typescript
// agentLoop.ts — add to RunAgentOptions
export interface RunAgentOptions {
  instruction: string;
  tenantId: string;
  sessionId: string;
  taskId: string;
  maxSteps: number;
  model: string;
  vpn?: string;
  systemPrompt?: string;  // ← NEW: override default system prompt
}

// In runAgentTask(), replace:
//   system: SYSTEM_PROMPT,
// with:
//   system: options.systemPrompt || SYSTEM_PROMPT,
```

### Scraper System Prompt

The scraper service provides a specialized system prompt when calling `runAgentTask()`. This prompt extends the agent's browser capabilities with scraper-specific instructions:

```
You are a web scraper strategy generator. You control a real browser and can see pages
through their accessibility tree.

[...standard agent tool docs from SYSTEM_PROMPT...]

## Your Mission

Given a URL and extraction prompt, generate a reusable Playwright strategy script.

## Workflow

1. **Navigate** to the target URL, take a snapshot
2. **Analyze** the page structure:
   - What type of page is this? (listing, detail, search results, single page)
   - What are the item boundaries? (cards, rows, sections)
   - Are there detail page links? What URL pattern do they follow?
   - Is there pagination? (next button, load more, infinite scroll)
3. **Explore** (if listing page):
   - Click a detail page link, snapshot it, analyze the structure
   - Go back, verify the listing is intact
   - Check pagination if present
4. **Generate** the strategy and call done() with a JSON response

## Strategy Generation Rules

- Use Playwright selectors for simple reliable fields (h1, .location, [data-testid])
- Use llm.extract() ONLY for unstructured content or semantic tasks (summarize, tag, classify)
- Combine multiple fields in ONE llm.extract() call (summary + tags + requirements in one schema)
- Pass markdown content to llm.extract(), NOT raw HTML
- Use URL pattern filtering over LLM for link gathering
- Use openTab() + Promise.all() for parallel detail page extraction (batches of 3-5)
- Output via console.log(JSON.stringify({ data, errors, metadata }))
- Wrap detail page visits in try/catch; collect errors but continue
- Generate a validate(output) function that checks data quality

## done() Response Format

Call done() with a JSON string containing:
{
  "strategy": "// Playwright script code...",
  "validate": "function validate(output) { ... }",
  "analysis": {
    "pageType": "listing|detail|search|single",
    "itemSelector": "CSS selector or description",
    "paginationType": "next_button|load_more|url_pattern|none",
    "detailUrlPattern": "/regex/ or null",
    "estimatedItems": 15,
    "fieldsFromSelectors": ["title", "location"],
    "fieldsFromLLM": ["summary", "tags", "requirements"]
  }
}
```

### Strategy Generation Flow

```
POST /scraper { url, prompt, schema?, name?, config? }
  │
  ├── Check dedup: SHA-256(url + prompt + schema) → existing scraper?
  │
  ├── Create scraper record in scraperStore (status: 'generating')
  │
  ├── Build instruction from url + prompt + schema
  │
  ├── runAgentTask({
  │     instruction: "Generate a scraper strategy for {url}. Extract: {prompt}. Schema: {schema}",
  │     systemPrompt: SCRAPER_SYSTEM_PROMPT,
  │     tenantId, sessionId, taskId,
  │     maxSteps: 20,
  │     model: config.scraperModel || config.agentModel,
  │   })
  │
  ├── Agent explores the page using existing tools:
  │   snapshot() → sees a11y tree with element structure
  │   extract_content("links") → sees URL patterns
  │   click(ref) → explores detail pages
  │   go_back() → returns to listing
  │   done(strategyJSON) → returns strategy
  │
  ├── Parse done() result → extract strategy + validate + analysis
  │
  ├── Test-execute strategy via scriptRunner (new sandbox with llm + openTab)
  │
  ├── Run validate() on test output
  │   ├── Pass → store strategy, update scraper status to 'active'
  │   └── Fail → retry agent with error context (max 2 retries)
  │
  └── Return scraper_id + test results via SSE (reuse agent SSE pattern)
```

### SSE Events

Strategy generation SSE reuses the agent's event stream with scraper-specific wrapper events:

```
event: agent_action  — forwarded from agent SSE (snapshot, navigate, click, think, etc.)
event: status        — { phase: "generating|testing|retrying", message }
event: complete      — { scraper_id, strategy_id, items_found, test_output }
event: error         — { message }
```

The client can connect to `/agent/stream/:taskId` directly to see agent progress, or to `/scraper/stream/:scraperId` for the wrapped version.

---

## Phase 2: Strategy Execution

Strategies are Playwright scripts that run in `scriptRunner`'s VM sandbox, enhanced with `llm.extract()` and `openTab()`.

### `llm.extract()` — Single LLM Tool

One tool for extraction, summarization, tagging, classification — all via schema.

```typescript
llm.extract(content: string, schema: object, instruction?: string): Promise<ExtractResult>

type ExtractResult =
  | { status: 'success'; data: any }
  | { status: 'error'; message: string }
```

**Errors are a feature**: when the LLM can't extract (e.g., "about us" page fed a job schema), it returns `{ status: 'error' }` instead of hallucinating. A run with 17 good items and 3 errors is a success.

### Caching

`SHA-256(content + schema + instruction)` → cache key. Cache hit = skip LLM entirely ($0). Stored in SQLite `llm_cache` table.

### Implementation: `llmTools.ts`

```typescript
import { generateText } from 'ai';
import { createHash } from 'crypto';
import { getCachedResponse, setCachedResponse } from './scraperStore.js';

// Uses the same resolveModel() pattern from agentLoop.ts
function resolveModel(modelId: string) {
  if (modelId.startsWith('claude')) {
    const { anthropic } = require('@ai-sdk/anthropic');
    return anthropic(modelId);
  }
  const { openai } = require('@ai-sdk/openai');
  return openai(modelId);
}

interface LLMCallTracker {
  calls: number;
  cacheHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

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

      const model = resolveModel(config.scraperExtractModel);
      const result = await generateText({
        model,
        system: buildExtractPrompt(schema, instruction),
        prompt: truncated,
        maxTokens: 4096,
        temperature: 0.1,
      });

      tracker.calls++;
      const usage = result.usage;
      tracker.totalInputTokens += usage.promptTokens;
      tracker.totalOutputTokens += usage.completionTokens;

      const parsed = parseJSON(result.text);
      const normalized: ExtractResult =
        parsed.status === 'error' ? { status: 'error', message: parsed.message || 'Extraction failed' } :
        parsed.status === 'success' ? { status: 'success', data: parsed.data } :
        { status: 'success', data: parsed };

      setCachedResponse(cacheKey, normalized, { ... });
      return normalized;
    },
  };

  return { tools, tracker };
}
```

### scriptRunner.ts Enhancement

```typescript
// Add to sandbox when running scraper strategies:
const { tools: llmTools, tracker: llmTracker } = createLLMTools(tenantId);

const openPages: Page[] = [];
async function openTab(url?: string): Promise<WrappedPage> {
  const newPage = await context.newPage();
  const wrapped = wrapPage(newPage, customPageMethods);
  openPages.push(newPage);
  if (url) await wrapped.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  return wrapped;
}

const sandbox = {
  page: wrappedPage,
  openTab,               // parallel tab extraction
  llm: llmTools,         // { extract: Function }
  console: sandboxConsole,
  getContent,
  // ... existing globals
};

// Cleanup + enriched result
for (const p of openPages) await p.close().catch(() => {});
return {
  output, error, duration,
  llmCalls: llmTracker.calls,
  cacheHits: llmTracker.cacheHits,
  llmTokens: { input: llmTracker.totalInputTokens, output: llmTracker.totalOutputTokens },
};
```

### Execution Flow

```
POST /scraper/:id/run
  │
  ├── Load strategy from scraperStore
  │
  ├── scriptRunner.runScript(strategy, timeout, sessionId, tenantId, {
  │     scraper: true,  // enables llm + openTab in sandbox
  │     vpn: scraperConfig.vpn,
  │   })
  │
  ├── Parse output → { data, errors, metadata }
  │
  ├── Validate (3 layers):
  │   1. Agent-written validate(output) — checks data quality
  │   2. Schema validation — checks structure vs stored JSON Schema
  │   3. Historical comparison — count anomalies vs previous runs
  │
  ├── valid? → store run, return results
  └── invalid? → trigger Phase 3 (Auto-Healing)
```

---

## Phase 3: Auto-Healing (via Agent)

Instead of a separate healer module with tier-1/tier-2 logic, healing uses the same agent with a healing-specific instruction. The agent can see the current page state and fix the strategy.

### What Triggers Healing

| Trigger Healing | Do NOT Trigger |
|-----------------|----------------|
| `data` is empty (zero items) | Some `llm.extract()` returned `{ status: 'error' }` |
| Strategy threw an exception | 3/20 pages had errors (17 good = success) |
| Data items don't match schema | Item count slightly different from last run |
| All extract calls returned errors | |
| Items < 10% of last success AND ≤ 1 item | |

### Healing Flow

```
Validation failure detected
  │
  ├── Check healing limits (cooldown, max attempts, broken threshold)
  │
  ├── Navigate to scraper URL, take snapshot
  │
  ├── runAgentTask({
  │     instruction: healingInstruction,  // includes broken strategy, errors, original prompt
  │     systemPrompt: HEALER_SYSTEM_PROMPT,
  │     tenantId, sessionId, taskId,
  │     maxSteps: 15,
  │     model: config.scraperModel,
  │   })
  │
  │   Agent sees:
  │   - Current page structure (via snapshot/extract_content)
  │   - The broken strategy code
  │   - What went wrong (validation errors, exceptions)
  │   - The original extraction prompt
  │
  │   Agent decides:
  │   - Patch selectors (if page structure changed slightly)
  │   - Rewrite strategy (if page changed significantly)
  │   - Report unfixable (if site is down or radically different)
  │
  ├── Parse agent result → new strategy
  │
  ├── Test-execute new strategy
  │   ├── Pass → update strategy, log heal event
  │   └── Fail → increment heal counter, mark 'broken' if limit reached
  │
  └── Return healed results or broken status
```

### Healing Limits

```typescript
const HEALING_LIMITS = {
  maxHealAttempts: 3,        // per failure event
  maxTotalHeals: 10,         // lifetime per scraper
  cooldownMinutes: 60,       // min time between heals
  markBrokenAfter: 3,        // consecutive failed heals → 'broken' status
};
```

### Three Validation Layers

1. **Agent-written `validate(output)`** — checks data quality (not error count)
   - Returns `{ valid: boolean, issues: Array<{ type: string, message: string }> }`
   - Checks: data array exists, not empty, items have expected fields

2. **Schema validation** — checks data structure against stored JSON Schema

3. **Historical comparison** (warnings only) — count anomalies vs previous successful runs
   - Items < 10% of last success AND ≤ 1 → heal
   - Items < 30% → warning only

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
  analysis TEXT,                        -- JSON: agent's page analysis (pageType, selectors, etc.)
  config TEXT,                          -- JSON: { maxPages, timeout, vpn, ... }
  agent_task_id TEXT,                   -- links to agent_tasks for generation history
  status TEXT NOT NULL DEFAULT 'active',-- active | generating | healing | broken | disabled
  heal_count INTEGER DEFAULT 0,
  consecutive_heal_failures INTEGER DEFAULT 0,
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
  agent_task_id TEXT,                   -- links to agent_tasks for this generation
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
```

---

## API Endpoints

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/scraper` | GET (html) | None | Scraper management frontend (JS handles auth client-side) |
| `/scraper` | POST | Tenant | Create scraper (SSE stream for progress) |
| `/scraper` | GET (json) | Tenant | List tenant's scrapers (via `Accept: application/json`) |
| `/scraper/:id` | GET | Tenant | Scraper details + metrics + recent runs |
| `/scraper/:id` | DELETE | Tenant | Delete scraper + cascade |
| `/scraper/:id/run` | POST | Tenant | Execute strategy (Phase 2) |
| `/scraper/:id/heal` | POST | Tenant | Force re-heal |
| `/scraper/:id/strategy` | GET | Tenant | View strategy code |
| `/scraper/:id/strategy` | PUT | Tenant | Edit strategy manually (saves to history) |
| `/scraper/:id/strategy/history` | GET | Tenant | Version history |
| `/scraper/:id/runs` | GET | Tenant | Run history |
| `/admin/scraper/cache` | GET | Admin | View LLM cache stats |
| `/admin/scraper/cache` | DELETE | Admin | Clear all cache |

### Key Request/Response Examples

**Create** (`POST /scraper`, `Accept: text/event-stream`):
```json
{
  "url": "https://company.com/careers",
  "prompt": "Extract all job vacancies with title, location, requirements, summary, and tags",
  "name": "TechCorp Careers",
  "schema": {
    "type": "object",
    "properties": { "jobs": { "type": "array", "items": { ... } } },
    "required": ["jobs"]
  },
  "config": { "maxPages": 5, "timeout": 120000, "vpn": "nl-ams-wg-003" }
}
```

Response SSE stream:
```
event: status       data: { "phase": "generating", "message": "Agent exploring page..." }
event: agent_action data: { "stepNumber": 1, "tools": [{ "name": "navigate", ... }], ... }
event: agent_action data: { "stepNumber": 2, "tools": [{ "name": "snapshot", ... }], ... }
event: agent_action data: { "stepNumber": 3, "tools": [{ "name": "think", ... }], ... }
event: status       data: { "phase": "testing", "message": "Testing strategy..." }
event: complete     data: { "scraper_id": "scr_...", "strategy_id": "str_...", "items_found": 12 }
```

**Run** (`POST /scraper/:id/run`):
```json
{
  "status": "success",
  "data": { "jobs": [...] },
  "errors": [{ "url": ".../about-us", "source": "llm.extract", "message": "Not a job page" }],
  "metadata": {
    "total_items": 12, "total_errors": 2, "pages_scraped": 3,
    "duration_ms": 45000, "llm_calls": 14, "cache_hits": 3,
    "estimated_cost_usd": 0.003
  }
}
```

---

## Implementation Plan

### Phase 1: Agent Enhancement + LLM Tools

| File | New/Mod | Description |
|------|---------|-------------|
| `services/agentLoop.ts` | Mod | Add optional `systemPrompt` to `RunAgentOptions`, use it in `generateText()` |
| `services/llmTools.ts` | New | `createLLMTools(tenantId)` → `{ tools: { extract }, tracker }` with SHA-256 caching |
| `services/scriptRunner.ts` | Mod | Add `scraper: true` option to inject `llm` + `openTab` into sandbox |

### Phase 2: Storage + Validation

| File | New/Mod | Description |
|------|---------|-------------|
| `services/scraperStore.ts` | New | SQLite CRUD for scrapers, strategies, runs, LLM cache |
| `services/outputValidator.ts` | New | Schema validation + `validate()` runner + history comparison |
| `services/config.ts` | Mod | Add scraper config: `scraperModel`, `scraperExtractModel`, healing limits |
| `services/types.ts` | Mod | Add scraper type definitions |

### Phase 3: Routes + System Prompts

| File | New/Mod | Description |
|------|---------|-------------|
| `routes/scraper.ts` | New | All `/scraper/*` handlers, scraper system prompt, strategy gen orchestration |
| `services/cdpProxy.ts` | Mod | Register scraper routes, serve `scraper.html` at `/scraper` |
| `public/index.html` | Mod | Add "Scraper" nav link in header |
| `public/agent.html` | Mod | Add "Scraper" nav link in header |

### Phase 4: Auto-Healing

| File | New/Mod | Description |
|------|---------|-------------|
| `services/scraperHealer.ts` | New | Healing orchestration: limits, cooldown, agent dispatch, broken state |

### Phase 5: Frontend (`/scraper` page)

| File | New/Mod | Description |
|------|---------|-------------|
| `public/scraper.html` | New | Full scraper management UI (see Frontend section below) |
| `services/cdpProxy.ts` | Mod | Serve `scraper.html` at `/scraper` |

### Dependency Graph

```
Phase 1 (agentLoop mod, llmTools, scriptRunner mod)
  └─► Phase 2 (scraperStore, outputValidator)
        └─► Phase 3 (routes, system prompts)
              └─► Phase 4 (healing)
                    └─► Phase 5 (frontend)
```

**Estimated new code**: ~1,800 lines (~600 backend + ~1,200 frontend) — down from ~2,300+ in v1 by reusing agent infra

### Configuration

```env
SCRAPER_MODEL=gpt-5.2              # strategy generation model (defaults to AGENT_MODEL)
SCRAPER_EXTRACT_MODEL=gpt-5-nano   # llm.extract() model ($0.05/$0.40 per M tokens)
SCRAPER_MAX_PAGES=5                # max pages per run
SCRAPER_TIMEOUT=120000             # strategy execution timeout (ms)
SCRAPER_HEAL_COOLDOWN=60           # minutes between heal attempts
SCRAPER_MAX_HEALS=10               # max lifetime heals per scraper
SCRAPER_MAX_CONCURRENT=3           # max concurrent runs per tenant
```

---

## Example: How the Agent Generates a Strategy

Given: `POST /scraper { url: "https://techcorp.com/careers", prompt: "Extract job vacancies with title, location, requirements, summary, and tags" }`

The agent runs with the scraper system prompt and does approximately:

```
Step 1: navigate("https://techcorp.com/careers")
        → sees listing page with job cards

Step 2: snapshot()
        → a11y tree shows:
          - heading "Open Positions" [level=1]
          - list:
            - listitem:
              - link "Senior Engineer" [e3] → /careers/senior-engineer
              - text: "Amsterdam, Netherlands"
            - listitem:
              - link "Product Designer" [e4] → /careers/product-designer
              ...
          - link "Next" [e25] → /careers?page=2

Step 3: think("Listing page with job cards. Links follow /careers/{slug} pattern.
         Pagination via 'Next' button. Let me check a detail page.", "curious")

Step 4: click("e3")  → navigates to /careers/senior-engineer
        → sees detail page with job description

Step 5: extract_content("markdown")
        → gets full job description as markdown

Step 6: think("Detail page has h1 for title, location in .job-meta, and the full
         description as article content. Title and location can be grabbed with
         selectors. Summary, requirements, and tags need llm.extract().", "confident")

Step 7: go_back()  → returns to listing

Step 8: done({
          "strategy": "const MAX_PAGES = 5; ...",
          "validate": "function validate(output) { ... }",
          "analysis": {
            "pageType": "listing",
            "itemSelector": "a[href^='/careers/']",
            "paginationType": "next_button",
            "detailUrlPattern": "/careers/[^/]+$",
            "estimatedItems": 15,
            "fieldsFromSelectors": ["title", "location"],
            "fieldsFromLLM": ["summary", "tags", "requirements"]
          }
        })
```

Total: ~8 steps, ~$0.08, ~30 seconds. The agent used its existing tools — no custom scraper workflow needed.

### Generated Strategy (from agent's done() result)

```javascript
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
        const location = await tab.$eval('.job-meta .location', el => el.textContent.trim()).catch(() => null);
        const md = await tab.getContent({ format: 'markdown', scope: 'article' });
        const result = await llm.extract(md.content, {
          type: 'object',
          properties: {
            requirements: { type: 'array', items: { type: 'string' } },
            summary: { type: 'string', description: 'Exactly 2 paragraphs' },
            tags: { type: 'array', items: { type: 'string' }, description: '5-8 relevant tags' },
          },
        });
        await tab.close();
        if (result.status === 'error') return { type: 'error', url, source: 'llm.extract', message: result.message };
        return { type: 'success', data: { title, location, ...result.data, url } };
      } catch (err) { return { type: 'error', url, source: 'navigation', message: err.message }; }
    }));
    for (const r of results) { r.type === 'success' ? items.push(r.data) : errors.push(r); }
  }

  const nextBtn = await page.$('a:has-text("Next"), a[rel="next"]');
  if (!nextBtn) break;
  await nextBtn.click();
  await page.waitForLoadState('networkidle');
}

console.log(JSON.stringify({
  data: { jobs: items }, errors,
  metadata: { url: BASE_URL, scraped_at: new Date().toISOString(),
    total_items: items.length, total_errors: errors.length, pages_scraped: pageNum },
}));
```

### Generated validate() (from agent's done() result)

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
    issues.push({ type: 'data_quality', message: `Only ${withTitle.length}/${output.data.jobs.length} have title` });
    return { valid: false, issues };
  }
  return { valid: true, issues };
}
```

---

## Frontend: `/scraper` Page

A dedicated single-page HTML app at `/scraper`, following the same design patterns as `/` (dashboard) and `/agent`. Dark theme (zinc-950), Tailwind via CDN, resizable panels, VNC viewer, auth via API key.

### Layout

```
┌─────────────────────────────────────────────────────────────────────┐
│  Header: FrontBrowser Scraper   [VNC fullscreen] [Dashboard] [Agent] [Logout]  │
├──────────────┬──────────────────────────────────────────────────────┤
│              │                                                      │
│  Scraper     │  VNC Viewer (iframe, resizable)                     │
│  List        │                                                      │
│  Sidebar     ├─── splitter (drag to resize) ────────────────────────┤
│              │                                                      │
│  - Active    │  Scraper Panel (tabbed)                              │
│  - Broken    │  ┌──────┬──────────┬─────────┬──────────┐           │
│  - Disabled  │  │Create│ Strategy │  Runs   │ Settings │           │
│              │  └──────┴──────────┴─────────┴──────────┘           │
│  [+ New]     │                                                      │
│              │  (content depends on selected tab)                   │
│              │                                                      │
├──────────────┴──────────────────────────────────────────────────────┤
│  Status bar: generation progress / run status / cost               │
└─────────────────────────────────────────────────────────────────────┘
```

### Components

**Header** (same pattern as `/agent`)
- Title: "FrontBrowser **Scraper**" (violet accent)
- VNC fullscreen toggle
- Nav links: Dashboard (`/`), Agent (`/agent`)
- User label + logout

**Sidebar — Scraper List** (resizable, like agent task history)
- Lists all tenant scrapers from `GET /scraper`
- Each item shows: name, URL (truncated), status dot (green=active, yellow=generating/healing, red=broken, gray=disabled), last run time, item count from last success
- Click to select → loads details in main panel
- `[+ New]` button at top → switches to Create tab
- Delete button on hover (with confirm)

**VNC Panel** (top, resizable)
- Same as `/agent`: iframe to `/vnc`, resizable splitter, fullscreen toggle
- Shows live browser state during strategy generation and runs

**Scraper Panel** (bottom, tabbed)

### Tab: Create

Shown when `[+ New]` is clicked or no scraper is selected.

```
┌─────────────────────────────────────────────────────┐
│  URL:     [https://company.com/careers            ] │
│  Prompt:  [Extract job vacancies with title,      ] │
│           [location, requirements, summary, tags  ] │
│  Name:    [TechCorp Careers                       ] │
│  Schema:  (optional JSON schema editor, collapsible)│
│                                                     │
│  [Create Scraper]                                   │
│                                                     │
│  Progress (SSE during generation):                  │
│  ● Navigating to URL...                             │
│  🧐 Listing page with job cards. Found /careers/... │
│  ● Exploring detail page...                         │
│  😎 Detail page has h1 title, .job-meta location... │
│  ● Testing strategy...                              │
│  ✓ Strategy generated: 12 items found               │
└─────────────────────────────────────────────────────┘
```

- URL + prompt are required, name is auto-generated from URL if empty
- Schema field is collapsible, uses a simple textarea with JSON validation
- Progress section shows forwarded agent SSE events (same rendering as `/agent` step log)
- On completion, automatically switches to the Strategy tab for the new scraper

### Tab: Strategy

Shows the current strategy code + validate function for the selected scraper.

```
┌──────────────────────────────────────────────────────┐
│  Strategy: str_abc123  (v3, healed 2x)    [Run Now] │
│  ┌────────────────────────────────────────────────┐  │
│  │  // CodeMirror editor (readonly by default)    │  │
│  │  const MAX_PAGES = 5;                          │  │
│  │  await page.goto(BASE_URL);                    │  │
│  │  ...                                           │  │
│  │                                      [Edit] [Save] │
│  └────────────────────────────────────────────────┘  │
│                                                      │
│  validate():                                         │
│  ┌────────────────────────────────────────────────┐  │
│  │  function validate(output) { ... }             │  │
│  └────────────────────────────────────────────────┘  │
│                                                      │
│  Analysis:                                           │
│  Page type: listing | Pagination: next_button        │
│  Detail URL: /careers/[^/]+$ | Est. items: 15        │
│  Selectors: title, location | LLM: summary, tags    │
│                                                      │
│  History: [v1 created] [v2 healed] [v3 healed]       │
└──────────────────────────────────────────────────────┘
```

- Strategy code in CodeMirror (same setup as `/` dashboard editor — material-darker theme)
- Read-only by default, `[Edit]` enables editing, `[Save]` saves to history via `PUT /scraper/:id/strategy`
- Strategy version history shown as clickable chips, loads old versions via `GET /scraper/:id/strategy/history`
- `[Run Now]` button triggers `POST /scraper/:id/run`
- Analysis section shows the agent's page analysis (from `done()` response)

### Tab: Runs

Run history for the selected scraper.

```
┌──────────────────────────────────────────────────────┐
│  Run History                              [Run Now]  │
│                                                      │
│  #12  ✓ success  12 items  45s  $0.003   2m ago     │
│  #11  ✓ success  12 items  38s  $0.001   1h ago     │  ← cache hits
│  #10  ⚕ healed   11 items  62s  $0.08    3h ago     │
│  #9   ✗ failed   0 items   12s  $0.00    3h ago     │  ← triggered heal
│  #8   ✓ success  13 items  41s  $0.002   1d ago     │
│                                                      │
│  ── Expanded run detail (#12): ──────────────────── │
│  Status: success                                     │
│  Items: 12 | Errors: 2 (informational)              │
│  LLM calls: 14 (3 cache hits)                       │
│  Duration: 45.2s | Cost: $0.003                     │
│                                                      │
│  Data preview:                                       │
│  ┌────────────────────────────────────────────────┐  │
│  │ { "jobs": [                                    │  │
│  │   { "title": "Senior Engineer", ... },         │  │
│  │   { "title": "Product Designer", ... },        │  │
│  │   ...                                          │  │
│  │ ] }                                            │  │
│  └────────────────────────────────────────────────┘  │
│                                                      │
│  Errors (informational):                             │
│  - /about-us: "Not a job page" (llm.extract)        │
│  - /team: "This is a team page" (llm.extract)       │
└──────────────────────────────────────────────────────┘
```

- List of runs from `GET /scraper/:id/runs`, most recent first
- Click to expand: shows full run details, data preview (collapsible JSON), errors
- Status indicators: green check (success), yellow wrench (healed), red X (failed)
- Cost and cache hit info per run
- `[Run Now]` starts a new run, shows progress inline

### Tab: Settings

Scraper configuration and danger zone.

```
┌──────────────────────────────────────────────────────┐
│  Scraper: TechCorp Careers                           │
│  URL: https://company.com/careers                    │
│  Prompt: Extract job vacancies with...               │
│  Created: 2026-02-23 | Last run: 2m ago             │
│                                                      │
│  Configuration:                                      │
│  Max pages:    [5    ]                               │
│  Timeout:      [120  ] seconds                       │
│  VPN config:   [nl-ams-wg-003  ▼]                   │
│                                                      │
│  Healing:                                            │
│  Status: active | Heals: 2/10 | Consecutive fails: 0│
│  [Force Heal]  [Reset Heal Counter]                  │
│                                                      │
│  Danger Zone:                                        │
│  [Disable Scraper]  [Delete Scraper]                 │
└──────────────────────────────────────────────────────┘
```

### Status Bar (bottom)

Persistent status bar (same pattern as `/agent`):
- During generation: spinner + agent progress ("Step 3 — exploring detail page...")
- During run: spinner + "Running strategy... 8/15 pages scraped"
- After completion: green dot + "12 items extracted in 45s — $0.003"
- On error: red dot + error message
- Cost tracking across operations

### Technical Notes

- Same auth pattern as `/agent`: API key from URL param or localStorage, validated against `/sessions`
- VNC iframe + splitter + fullscreen: reuse same code from `/agent`
- Sidebar splitter: reuse same code from `/agent`
- CodeMirror for strategy editor: same setup as `/` dashboard
- SSE during generation: connect to `/agent/stream/:taskId` for real-time agent progress
- Nav links in header: Dashboard (`/`), Agent (`/agent`), Scraper (`/scraper`) — add to all three pages
- All panel sizes saved to `localStorage` (`fb-scraper-sidebar-w`, `fb-scraper-vnc-h`, etc.)

---

## Risk Mitigation

| Risk | Mitigation |
|------|------------|
| Dangerous generated strategy | Existing sandbox (no fs/net/process) |
| Bad LLM JSON | `parseJSON()` with fallback regex + status wrapper |
| Healing cost spiral | Cooldown + max attempts + broken state |
| Agent takes too many steps | `maxSteps: 20` for generation, `maxSteps: 15` for healing |
| Site blocks scraper | Stealth extensions + VPN + cookie consent handler |
| Pagination infinite loop | `maxPages` limit + URL dedup in strategy |
| LLM cache unbounded | TTL + admin purge endpoint |
| Agent generates bad strategy | Test-execute before storing, retry with error context |

---

## Changes from v1 Plan

| v1 (before agent) | v2 (agent-powered) | Why |
|--------------------|--------------------|-----|
| Custom `scraperAgent.ts` (fixed 4-6 step workflow) | Uses `runAgentTask()` with scraper system prompt | Agent already has all browser tools |
| Custom `modelRouter.ts` (multi-provider LLM) | Reuses `resolveModel()` from agentLoop | Same function, no duplication |
| Custom SSE event system | Reuses agent SSE via `getActiveTask().emitter` | Same pattern, wrap with scraper events |
| ~2,300+ lines new code | ~1,800 lines (~600 backend + ~1,200 frontend) | Less backend code by reusing agent |
| Fixed-step workflow (predictable but rigid) | Agent loop (flexible, handles edge cases) | Agent can adapt to unexpected page structures |
| Separate strategy gen from browser tools | Strategy gen IS the agent using browser tools | Natural fit — agent explores & generates |
| Tier 1 quick heal + Tier 2 full regen | Single agent heal (adapts approach itself) | Agent decides whether to patch or rewrite |

## Related

- [Agent Implementation](../../browser/server/services/agentLoop.ts)
- [Agent Tools](../../browser/server/services/agentTools.ts)
- [Snapshot Builder](../../browser/server/services/snapshotBuilder.ts)
- [Content Extractor](../../browser/server/services/contentExtractor.ts)
- [Script Runner](../../browser/server/services/scriptRunner.ts)
