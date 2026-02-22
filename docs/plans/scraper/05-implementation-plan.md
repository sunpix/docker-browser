# Autonomous Scraper — Implementation Plan

> Step-by-step implementation order with file-level detail.

---

## Implementation Phases

### Phase 0: Prerequisites (Already Exists)

These services already exist and need minor modifications:

- [x] `scriptRunner.ts` — Sandboxed script execution
- [x] `contentExtractor.ts` — Multi-format content extraction + accessibility tree
- [x] `sessionManager.ts` — Per-tenant browser sessions
- [x] `cdpProxy.ts` — HTTP routing + auth
- [x] `aiService.ts` — AI script generation (basic, will be superseded)
- [x] `config.ts` — Configuration management
- [x] `types.ts` — Type definitions

### Phase 1: LLM Tool + Extended Script Runner

**Goal**: Make `llm.extract()` available in the script sandbox with response caching.

**Files to create:**

1. **`services/llmTools.ts`** — Single `llm.extract()` implementation
   - `createLLMTools(tenantId)` → returns `{ tools: { extract }, tracker }`
   - Content truncation (15k chars max)
   - Cache check before LLM call (SHA-256 of content + schema + instruction)
   - LLM can return `{ _error: true, message }` for bad input
   - JSON response parsing with fallback strategies
   - Call tracking (count, tokens, cache hits)

2. **`services/modelRouter.ts`** — Multi-provider LLM abstraction
   - Route by task type: `content-extraction`, `code-generation`, `agent-reasoning`
   - Support OpenAI + Anthropic providers
   - Env var overrides per task type
   - Token usage tracking

**Files to modify:**

3. **`services/scriptRunner.ts`** — Inject `llm` and `openTab` into sandbox
   - Add `llm` to sandbox globals (only `{ extract }`)
   - Add `openTab(url?)` — creates a new page from the same BrowserContext
     - Wrapped with the same `customPageMethods` map as the main page
     - All current and future page-level tools work on tabs automatically
     - Sandbox globals (`llm`, `console`, etc.) are already shared
     - Tracks all opened pages for automatic cleanup after script finishes
   - Refactor: extract `customPageMethods` definition so it's reused for both the
     main page and `openTab()` pages — single source of truth for page extensions
   - Return LLM metrics in script result: `{ llmCalls, cacheHits, llmTokens }`

**Testing:**
- Manual test: write a script via `/run` that uses `llm.extract()`
- Verify JSON extraction works with GPT-5 Nano
- Verify cache hit on identical call
- Verify `_error` response for bad content

### Phase 2: Scraper Storage + Validation

**Goal**: Persistent storage for scrapers, strategies, runs, and LLM cache.

**Files to create:**

1. **`services/scraperStore.ts`** — SQLite CRUD
   - `initScraperStore()` — Create tables (scrapers, strategy_history, scraper_runs, llm_cache)
   - `createScraper(data)` → scraper with crypto-random IDs
   - `getScraper(id)` / `getScraperByHash(tenantId, hash)` — Lookup + dedup
   - `listScrapers(tenantId)` → array with metrics
   - `updateScraper(id, updates)` — Partial update, saves old strategy to history
   - `deleteScraper(id)` — Cascade delete (runs + history)
   - `recordRun(scraperId, data)` — Insert run
   - `getRecentRuns(scraperId, limit)` / `getLastSuccessfulRun(scraperId)`
   - `getCachedResponse(cacheKey)` / `setCachedResponse(cacheKey, data, meta)` — LLM cache
   - `listCacheEntries(limit, offset)` / `deleteCacheEntry(id)` / `clearCache()` — Admin
   - ID generation: `crypto.randomBytes(10).toString('base64url')` prefixed with `scr_` or `str_`

2. **`services/outputValidator.ts`** — Validation runner
   - `validateOutput(output, schema)` → `{ valid, errors }` — Schema validation
   - `runValidateFunction(code, output)` → `{ valid, errors }` — Runs agent-written validate()
   - `compareWithHistory(scraperId, output)` → `{ valid, warnings }` — Historical comparison
   - Simple JSON Schema subset validator (types, required, enum — no ajv dependency)

**Files to modify:**

3. **`services/config.ts`** — Add scraper env vars
4. **`services/types.ts`** — Add scraper type definitions

**Testing:**
- CRUD operations
- Dedup: same (url, prompt, schema) returns existing scraper
- Validation rules: empty, schema mismatch, _error items, count anomaly
- validate() function execution in sandbox

### Phase 3: Strategy Generation Agent

**Goal**: AI agent that analyzes a website and generates a strategy + validate() function.

**Files to create:**

1. **`services/scraperAgent.ts`** — Strategy generation orchestrator
   - `generateStrategy(options)` → `{ strategy, validate_fn, schema, fingerprint, testOutput }`
   - Fixed-step workflow (not open-ended):
     1. Navigate + observe (atree + markdown + links)
     2. Analyze page type + URL patterns via LLM
     3. Explore detail page if index→detail pattern detected
     4. Generate strategy + validate() via LLM
     5. Test strategy via `runScript()`
     6. Validate output with validate() + schema
     7. If failed: send error to LLM, get fixed strategy (max 3 attempts)
   - Generates page fingerprint
   - Infers output schema if not provided
   - Emits SSE events: `status`, `thought` (with emotion), `complete`, `error`
   - Uses medium-tier model for reasoning (GPT-4o / Sonnet)

**Key design: Structured steps vs. open-ended agent loop**

Fixed sequence of 4–6 LLM calls, not an open-ended ReAct loop. Benefits:
- Predictable cost ($0.05–0.20)
- Faster (no unnecessary observation loops)
- More reliable (structured workflow)
- The task is well-defined enough for this approach

**SSE thought events with emotion:**
- Agent reasoning visible to user in real-time
- Emotions: `curious`, `confident`, `focused`, `confused`, `hopeful`, `satisfied`, `concerned`, `determined`, `surprised`

**Testing:**
- Integration test: generate strategy for a known jobs site
- Verify strategy runs and produces valid output
- Verify validate() catches bad output
- Verify URL pattern detection

### Phase 4: API Endpoints

**Goal**: HTTP API for creating, running, and managing scrapers.

**Files to create:**

1. **`routes/scraper.ts`** — Route handlers
   - `POST /scraper` — Create scraper (SSE stream for progress)
     - Dedup check: if (url, prompt, schema) exists, return existing
     - Stream `status`, `thought`, `complete` events
   - `GET /scraper` — List scrapers (with metrics summary)
   - `GET /scraper/:id` — Get scraper details + metrics + recent runs
   - `DELETE /scraper/:id` — Delete scraper + cascade
   - `POST /scraper/:id/run` — Execute strategy
     - Run → validate → return or heal
   - `POST /scraper/:id/heal` — Force re-heal
   - `GET /scraper/:id/strategy` — View strategy code
   - `PUT /scraper/:id/strategy` — Edit strategy (saves to history)
   - `GET /scraper/:id/strategy/history` — Version history
   - `GET /scraper/:id/runs` — Run history with pagination
   - `GET /admin/scraper/cache` — LLM cache admin (Admin auth)
   - `DELETE /admin/scraper/cache/:id` — Delete cache entry (Admin auth)
   - `DELETE /admin/scraper/cache` — Clear all cache (Admin auth)

**Files to modify:**

2. **`services/cdpProxy.ts`** — Register `/scraper/*` and `/admin/scraper/*` routes

**Testing:**
- Full flow: create → run → verify JSON output
- Dedup: POST same (url, prompt, schema) twice → same scraper
- SSE streaming during creation
- Edit strategy → run → verify
- Cache admin endpoints

### Phase 5: Auto-Healing

**Goal**: Detect failures and automatically repair strategies.

**Files to create:**

1. **`services/scraperHealer.ts`** — Healing orchestrator
   - `healScraper(scraperId, failedOutput, errors, tenantId)` → `HealResult`
   - Page fingerprint generation + comparison
   - Tier 1: Quick heal (patch selectors via LLM, keep schema)
   - Tier 2: Full regeneration (re-run scraperAgent with original prompt)
   - Healing limits (cooldown, max attempts, broken status)
   - Saves healed strategy to history
   - New `strategy_id` on each heal

**Files to modify:**

2. **`routes/scraper.ts`** — Wire healing into run flow
   - After `runScript()`: validate → if invalid: heal → retry → return

**Testing:**
- Simulate selector breakage, verify quick heal works
- Simulate major layout change, verify full regen
- Verify healing limits + broken status
- Verify strategy history tracks heals

### Phase 6: Admin Dashboard

**Goal**: Admin page for managing strategies, viewing runs, and cache management.

**Files to create:**

1. **`public/scraper.html`** — Strategy management admin page
   - **Create form**: URL + prompt + optional schema + name
   - **Strategy list**: Status indicators (active/healing/broken), last run time, success rate
   - **Strategy editor**: Syntax-highlighted code editor (CodeMirror or Monaco)
     - View generated strategy
     - Edit and save changes
     - View version history + rollback
   - **Run viewer**: Execute strategy and see output
   - **Run history table**: Status, item count, duration, cost, errors
   - **LLM cache manager**: View entries, hit counts, delete individual or all
   - **Metrics dashboard**: Success rate, heal count, cost per run

---

## Dependency Graph

```
Phase 1: LLM Tool           Phase 2: Storage + Validation
  llmTools.ts                  scraperStore.ts
  modelRouter.ts               outputValidator.ts
  scriptRunner.ts (mod)        config.ts (mod)
       │                            │
       └──────────┬─────────────────┘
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
           Phase 6: Admin Dashboard
             public/scraper.html
```

## File Summary

| Priority | File | New/Mod | Phase | Lines (est.) |
|----------|------|---------|-------|-------------|
| P0 | `services/llmTools.ts` | New | 1 | ~120 |
| P0 | `services/modelRouter.ts` | New | 1 | ~200 |
| P0 | `services/scriptRunner.ts` | Mod | 1 | ~15 |
| P1 | `services/scraperStore.ts` | New | 2 | ~250 |
| P1 | `services/outputValidator.ts` | New | 2 | ~150 |
| P1 | `services/config.ts` | Mod | 2 | ~15 |
| P1 | `services/types.ts` | Mod | 2 | ~80 |
| P2 | `services/scraperAgent.ts` | New | 3 | ~400 |
| P3 | `routes/scraper.ts` | New | 4 | ~300 |
| P3 | `services/cdpProxy.ts` | Mod | 4 | ~25 |
| P4 | `services/scraperHealer.ts` | New | 5 | ~280 |
| P5 | `public/scraper.html` | New | 6 | ~500 |
| | **Total new code** | | | **~2,300** |

## Configuration

```env
# Scraper configuration
SCRAPER_MAX_PAGES=5              # Max pages to scrape per run
SCRAPER_TIMEOUT=120000           # Strategy execution timeout (ms)
SCRAPER_HEAL_COOLDOWN=60         # Minutes between heal attempts
SCRAPER_MAX_HEALS=10             # Max lifetime heals per scraper
SCRAPER_MAX_CONCURRENT=3         # Max concurrent scraper runs per tenant

# Model routing
AGENT_MODEL_AGENT_REASONING=gpt-4o          # For strategy generation analysis
AGENT_MODEL_CONTENT_EXTRACTION=gpt-5-nano   # For llm.extract() in strategies
AGENT_MODEL_CODE_GENERATION=gpt-4o          # For strategy code generation
```

## Risk Mitigation

| Risk | Mitigation |
|------|------------|
| Generated strategy is wrong/dangerous | Runs in existing sandbox (no fs/net/process access) |
| `llm.extract()` returns bad JSON | `parseJSON()` with fallback regex + `_error` response |
| Healing loop burns money | Cooldown + max attempts + broken state |
| Cheap model too dumb for extraction | Start with GPT-5 Nano, fall back to GPT-4o-mini |
| Website blocks scraper | FrontBrowser has stealth extensions + VPN |
| Strategy generation takes too long | 120s timeout + SSE progress updates |
| Pagination infinite loop | `maxPages` limit + URL dedup |
| Duplicate scrapers | Unique constraint on (url, prompt, schema_hash) per tenant |
| LLM cache grows unbounded | TTL on cache entries + admin purge endpoint |
| Strategy edit breaks validation | Edits saved to history, easy rollback |
