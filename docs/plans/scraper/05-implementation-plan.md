# Autonomous Scraper — Implementation Plan

> Step-by-step implementation order with file-level detail.

---

## Implementation Phases

### Phase 0: Prerequisites (Already Exists)

These services already exist and only need minor modifications:

- [x] `scriptRunner.ts` — Sandboxed script execution
- [x] `contentExtractor.ts` — Multi-format content extraction + accessibility tree
- [x] `sessionManager.ts` — Per-tenant browser sessions
- [x] `cdpProxy.ts` — HTTP routing + auth
- [x] `aiService.ts` — AI script generation (basic)
- [x] `config.ts` — Configuration management
- [x] `types.ts` — Type definitions

### Phase 1: LLM Tools + Extended Script Runner

**Goal**: Make `llm.*` tools available in the script sandbox.

**Files to create:**
1. `services/llmTools.ts` — Cheap LLM tool implementations
   - `createLLMTools(tenantId)` → returns `{ tools, tracker }`
   - Tools: `extract`, `extractList`, `summarize`, `generateTags`, `classify`
   - Uses `modelRouter.ts` (or direct API calls if modelRouter isn't built yet)
   - All calls use cheapest model (GPT-5 Nano / Haiku)
   - Input truncation per tool type
   - JSON response parsing with fallback strategies

**Files to modify:**
2. `services/scriptRunner.ts` — Inject `llm` into sandbox
   - Add `llm` to the sandbox globals
   - Track LLM call metrics in script result
   - No changes to validation/security (llm tools are read-only API calls)

**Files to create (if modelRouter doesn't exist yet):**
3. `services/modelRouter.ts` — Multi-provider LLM abstraction
   - Route by task type: `content-extraction`, `classification`, `code-generation`, `agent-reasoning`
   - Support OpenAI + Anthropic providers
   - Env var overrides per task type

**Testing:**
- Write a manual test script that uses `llm.extract()` via `/run`
- Verify JSON extraction works with GPT-5 Nano
- Check cost tracking in response

### Phase 2: Scraper Storage

**Goal**: Persistent storage for scrapers, scripts, and run history.

**Files to create:**
1. `services/scraperStore.ts` — SQLite CRUD
   - `initScraperStore()` — Create tables
   - `createScraper(data)` → scraper object
   - `getScraper(id)` → scraper or null
   - `listScrapers(tenantId)` → array
   - `updateScraper(id, updates)` — Partial update
   - `deleteScraper(id)` — Delete + cascade runs
   - `recordRun(scraperId, data)` — Insert run record
   - `getRecentRuns(scraperId, limit)` → array
   - `getLastSuccessfulRun(scraperId)` → run or null

**Files to create:**
2. `services/outputValidator.ts` — Schema validation
   - `validateOutput(output, schema)` → ValidationResult
   - Checks: parse, empty, schema match, field presence, count anomaly
   - Simple JSON Schema subset validator (no need for ajv — keep deps minimal)

**Files to modify:**
3. `services/config.ts` — Add scraper env vars
   - `SCRAPER_MAX_PAGES` (default: 5)
   - `SCRAPER_TIMEOUT` (default: 120000)
   - `SCRAPER_HEAL_COOLDOWN` (default: 60 min)
   - `SCRAPER_MAX_HEALS` (default: 10)

**Testing:**
- Unit test CRUD operations
- Unit test validation rules

### Phase 3: Script Generation Agent

**Goal**: AI agent that analyzes a website and generates an extraction script.

**Files to create:**
1. `services/scraperAgent.ts` — Script generation orchestrator
   - `generateScraper(options)` → `{ script, schema, fingerprint, testOutput }`
   - Fixed-step agent loop (not general-purpose):
     1. Navigate + observe (atree + markdown + links)
     2. Analyze page type via LLM
     3. Explore detail pages if needed
     4. Generate script via LLM
     5. Test script via `runScript()`
     6. Validate output
     7. Retry with error feedback (max 3 attempts)
   - Generates page fingerprint
   - Infers output schema if not provided
   - Uses medium-tier model for reasoning (GPT-4o / Sonnet)

**Key design decision: Structured steps vs. open-ended agent loop**

The scraper agent uses a **fixed sequence of LLM calls** rather than an open-ended observe-think-act loop. Reasons:
- Predictable cost (4-6 LLM calls vs. potentially 25+)
- Faster (no unnecessary observation loops)
- More reliable (structured workflow, not emergent behavior)
- The task is well-defined enough to not need open-ended exploration

**Testing:**
- Integration test: generate scraper for a known job site
- Verify generated script runs and produces valid output

### Phase 4: API Endpoints

**Goal**: HTTP API for creating, running, and managing scrapers.

**Files to create:**
1. `routes/scraper.ts` — Route handlers
   - `POST /scraper` — Create scraper (SSE stream for progress)
   - `GET /scraper` — List scrapers
   - `GET /scraper/:id` — Get scraper details + metrics
   - `DELETE /scraper/:id` — Delete scraper
   - `POST /scraper/:id/run` — Run scraper
   - `POST /scraper/:id/heal` — Force heal
   - `GET /scraper/:id/script` — View script
   - `PUT /scraper/:id/script` — Update script manually
   - `GET /scraper/:id/runs` — Run history

**Files to modify:**
2. `services/cdpProxy.ts` — Register scraper routes
   - Add route matching for `/scraper/*`
   - All endpoints require Tenant auth

**Testing:**
- Full API test: create → run → verify JSON output
- Test SSE streaming during creation

### Phase 5: Auto-Healing

**Goal**: Detect failures and automatically repair scraper scripts.

**Files to create:**
1. `services/scraperHealer.ts` — Healing orchestrator
   - `healScraper(scraperId, failedOutput, validationResult, tenantId)` → HealResult
   - Tier 1: Quick heal (patch selectors via LLM)
   - Tier 2: Full regeneration (re-run scraperAgent)
   - Healing limits (cooldown, max attempts, broken status)
   - Page fingerprint comparison

**Files to modify:**
2. `routes/scraper.ts` — Wire healing into run flow
   - After `runScript()`: validate → if invalid: heal → retry → return

**Testing:**
- Simulate selector breakage, verify quick heal works
- Simulate major layout change, verify full regen works
- Verify broken status after repeated failures

### Phase 6: Polish & Dashboard

**Goal**: Dashboard UI for managing scrapers (optional, lower priority).

**Files to create/modify:**
1. `public/scraper.html` (or section in `index.html`) — Scraper management UI
   - Create scraper form (URL, type, name)
   - List existing scrapers with status indicators
   - Run button + output viewer
   - Script viewer/editor
   - Run history table

---

## Dependency Graph

```
Phase 1: LLM Tools        Phase 2: Scraper Store
  llmTools.ts                scraperStore.ts
  modelRouter.ts             outputValidator.ts
  scriptRunner.ts (mod)      config.ts (mod)
       │                          │
       └──────────┬───────────────┘
                  │
           Phase 3: Agent
             scraperAgent.ts
                  │
           Phase 4: API
             routes/scraper.ts
             cdpProxy.ts (mod)
                  │
           Phase 5: Healing
             scraperHealer.ts
             routes/scraper.ts (mod)
                  │
           Phase 6: Dashboard
             public/scraper.html
```

## File Summary

| Priority | File | New/Mod | Phase | Lines (est.) |
|----------|------|---------|-------|-------------|
| P0 | `services/llmTools.ts` | New | 1 | ~200 |
| P0 | `services/modelRouter.ts` | New | 1 | ~200 |
| P0 | `services/scriptRunner.ts` | Mod | 1 | ~20 |
| P1 | `services/scraperStore.ts` | New | 2 | ~180 |
| P1 | `services/outputValidator.ts` | New | 2 | ~120 |
| P1 | `services/config.ts` | Mod | 2 | ~15 |
| P1 | `services/types.ts` | Mod | 2 | ~60 |
| P2 | `services/scraperAgent.ts` | New | 3 | ~350 |
| P3 | `routes/scraper.ts` | New | 4 | ~250 |
| P3 | `services/cdpProxy.ts` | Mod | 4 | ~20 |
| P4 | `services/scraperHealer.ts` | New | 5 | ~250 |
| P5 | `public/scraper.html` | New | 6 | ~300 |
| | **Total new code** | | | **~1,900** |

## Configuration Defaults

```env
# Scraper configuration
SCRAPER_MAX_PAGES=5              # Max pages to scrape per run
SCRAPER_TIMEOUT=120000           # Script execution timeout (ms)
SCRAPER_HEAL_COOLDOWN=60         # Minutes between heal attempts
SCRAPER_MAX_HEALS=10             # Max lifetime heals per scraper
SCRAPER_MAX_CONCURRENT=3         # Max concurrent scraper runs per tenant

# Model routing (Phase 1)
AGENT_MODEL_AGENT_REASONING=gpt-4o          # For script generation analysis
AGENT_MODEL_CONTENT_EXTRACTION=gpt-5-nano   # For llm.extract(), llm.summarize()
AGENT_MODEL_CODE_GENERATION=gpt-4o          # For script generation
AGENT_MODEL_CLASSIFICATION=gpt-5-nano       # For llm.classify(), llm.generateTags()
```

## Risk Mitigation

| Risk | Mitigation |
|------|------------|
| Generated script is wrong/dangerous | Script runs in existing sandbox (no fs/net/process access) |
| LLM extraction returns bad JSON | Robust `parseJSON()` with fallback regex extraction |
| Healing loop burns money | Cooldown + max attempts + broken state |
| Cheap model too dumb for extraction | Start with GPT-5 Nano, fall back to GPT-4o-mini if accuracy <80% |
| Website blocks scraper | FrontBrowser already has stealth + VPN |
| Script generation takes too long | 120s timeout + progress SSE updates |
| Pagination infinite loop | `maxPages` limit + dedup check on URLs/items |
