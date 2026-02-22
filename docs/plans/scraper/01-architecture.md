# Autonomous Scraper — Architecture

---

## System Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                        Client / JobNext                            │
│                                                                    │
│  POST /scraper { url, prompt, schema? }  POST /scraper/:id/run   │
│           │                                        │               │
└───────────┼────────────────────────────────────────┼───────────────┘
            │                                        │
            ▼                                        ▼
┌───────────────────────────────┐ ┌──────────────────────────────────┐
│   PHASE 1: Strategy Creation  │ │   PHASE 2: Strategy Execution    │
│   (One-time, expensive)       │ │   (Repeated, cheap)              │
│                               │ │                                  │
│  ┌─────────────────────────┐  │ │  ┌────────────────────────────┐  │
│  │  scraperAgent.ts         │  │ │  │  scriptRunner.ts (existing)│  │
│  │                         │  │ │  │                            │  │
│  │  1. Navigate to URL     │  │ │  │  Runs stored strategy      │  │
│  │  2. Read atree          │  │ │  │  with llm.extract()        │  │
│  │  3. Analyze layout      │  │ │  │  (cached LLM calls)        │  │
│  │  4. Detect patterns     │  │ │  │                            │  │
│  │     - listing/grid      │  │ │  └────────────┬───────────────┘  │
│  │     - pagination        │  │ │               │                   │
│  │     - detail links      │  │ │               ▼                   │
│  │     - URL patterns      │  │ │  ┌────────────────────────────┐  │
│  │  5. Generate strategy   │  │ │  │  Validation                │  │
│  │  6. Generate validate() │  │ │  │                            │  │
│  │  7. Test strategy       │  │ │  │  1. Agent-written validate │  │
│  │  8. Store if valid      │  │ │  │  2. Schema validation      │  │
│  └─────────┬───────────────┘  │ │  │  3. llm.extract() errors   │  │
│            │                  │ │  └────────────┬───────────────┘  │
│            ▼                  │ │               │                   │
│  ┌─────────────────────────┐  │ │      ┌────────┴────────┐         │
│  │  scraperStore.ts         │  │ │      │                 │         │
│  │  (SQLite)               │  │ │  valid ✓          invalid ✗      │
│  │                         │  │ │      │                 │         │
│  │  - strategy code        │  │ │      ▼                 ▼         │
│  │  - validate function    │  │ │  Return JSON     PHASE 3: Heal   │
│  │  - output schema        │  │ │                                  │
│  │  - page fingerprint     │  │ └──────────────────────────────────┘
│  │  - run history          │  │
│  │  - llm cache            │  │
│  └─────────────────────────┘  │
└───────────────────────────────┘

                    PHASE 3: Auto-Healing
                    ┌─────────────────────────────────────┐
                    │                                     │
                    │  1. Quick Heal (cheap, ~$0.02)      │
                    │     - Get current atree/markdown    │
                    │     - Compare with stored snapshot  │
                    │     - LLM patches broken selectors  │
                    │     - Re-run and validate           │
                    │                                     │
                    │  2. Full Regeneration (if #1 fails) │
                    │     - Re-run Phase 1 from scratch   │
                    │     - Generate new strategy         │
                    │     - Update stored strategy        │
                    │                                     │
                    └─────────────────────────────────────┘
```

## Data Flow: Strategy Generation

```
User Request                         AI Agent Loop                              Output
────────────                         ──────────────                             ──────

POST /scraper                        ┌─── Step 1: Navigate ───────────┐
{ url, prompt,             ───────>  │ page.goto(url)                 │
  schema? }                          │ wait for networkidle            │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 2: Observe ────────────┐
                                     │ getEnrichedSnapshot(page)      │
                                     │ → accessibility tree + refs    │
                                     │ Extract page markdown           │
                                     │ Extract links + URL patterns   │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 3: Analyze ────────────┐
                                     │ LLM identifies:                │
                                     │ - Page type (listing/single)   │
                                     │ - Item selectors               │
                                     │ - Pagination pattern           │
                                     │ - Detail page link pattern     │
                                     │   (URL filter vs LLM filter)   │
                                     │ - Data fields available        │
                                     │ - What needs LLM vs Playwright │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 4: Explore (optional) ─┐
                                     │ Click into a detail page       │
                                     │ Read detail page structure     │
                                     │ Go back to listing             │
                                     │ Check pagination (next page)   │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 5: Generate Strategy ──┐
                                     │ LLM writes Playwright script   │
                                     │ with llm.extract() calls       │
                                     │ + validate() function          │  ──> Stored
                                     │ Handles pagination loop        │
                                     │ Uses URL filters where possible│
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 6: Test & Validate ────┐
                                     │ Run generated strategy          │
                                     │ Run validate() on output       │
                                     │ Fix if needed (up to 3 tries)  │
                                     └──────────────┬─────────────────┘
                                                    │
                                                    ▼
                                     { scraper_id, strategy_id,
                                       strategy, validate_fn,
                                       schema, fingerprint,
                                       test_output }
```

## Data Flow: Strategy Execution (Cheap Run)

```
POST /scraper/:id/run     ──>  Load strategy from store
                               ──>  scriptRunner.runScript(code, ...)
                                       │
                                       ├── page.goto(url)                        ← Main tab
                                       ├── page.$$('.job-card')                  ← Pure Playwright (free)
                                       ├── URL filter: /vacature/* only          ← Pure JS (free)
                                       │
                                       ├── openTab(url) × N (batches of 3-5)    ← Parallel tabs!
                                       │   ├── tab.getContent()                  ← Per tab (free)
                                       │   ├── llm.extract(md, schema)           ← Per tab (cached)
                                       │   │   ├── status: 'success' → items.push(data)
                                       │   │   └── status: 'error'  → errors.push(...)
                                       │   └── tab.close()
                                       │
                                       └── console.log(JSON.stringify({ data, errors, metadata }))
                                       │
                               <──  { data: {jobs:[...]}, errors: [...], metadata: {...} }
                               ──>  Run validate() on data (NOT on errors)
                               ──>  Validate data against schema
                               ──>  Return results (errors are informational)
                               ──>  Heal only if DATA is broken
```

## New Files

| File | Purpose |
|------|---------|
| `services/scraperAgent.ts` | Orchestrates Phase 1: strategy generation via agent loop |
| `services/scraperStore.ts` | SQLite persistence for scrapers, strategies, runs, fingerprints, LLM cache |
| `services/scraperHealer.ts` | Auto-healing: detect failures, patch strategies, regenerate |
| `services/llmTools.ts` | Single `llm.extract()` tool with response caching |
| `services/outputValidator.ts` | Schema validation + agent-written validation runner |
| `routes/scraper.ts` | HTTP endpoints: `/scraper/*` |

## Modified Files

| File | Change |
|------|--------|
| `services/scriptRunner.ts` | Extend sandbox with `llm` global |
| `services/cdpProxy.ts` | Register `/scraper/*` routes |
| `services/config.ts` | Add scraper-specific env vars |
| `services/types.ts` | Add scraper type definitions |

## Database Schema

```sql
-- Stored scrapers (one per unique url + prompt + schema combination)
CREATE TABLE scrapers (
  id TEXT PRIMARY KEY,                  -- 'scr_' + crypto random (url-safe)
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,                   -- Human-readable name
  url TEXT NOT NULL,                    -- Target URL
  prompt TEXT NOT NULL,                 -- User's extraction prompt/instructions
  strategy_id TEXT NOT NULL,            -- 'str_' + crypto random (url-safe)
  strategy TEXT NOT NULL,               -- Generated Playwright strategy script
  validate_fn TEXT,                     -- Agent-written validation function (JS)
  output_schema TEXT,                   -- JSON Schema for expected output
  schema_hash TEXT,                     -- Hash of (url + prompt + schema) for dedup
  page_fingerprint TEXT,                -- Structural fingerprint for change detection
  config TEXT,                          -- JSON: { maxPages, timeout, vpn, ... }
  status TEXT NOT NULL DEFAULT 'active',-- 'active', 'healing', 'broken', 'disabled'
  heal_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_success_at INTEGER,
  UNIQUE(tenant_id, schema_hash)       -- One strategy per (url, prompt, schema)
);

-- Strategy version history (for rollback)
CREATE TABLE strategy_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scraper_id TEXT NOT NULL,
  strategy_id TEXT NOT NULL,            -- The strategy_id at this version
  strategy TEXT NOT NULL,
  validate_fn TEXT,
  reason TEXT,                          -- 'created', 'healed', 'manual_edit'
  created_at INTEGER NOT NULL,
  FOREIGN KEY (scraper_id) REFERENCES scrapers(id)
);

-- Run history
CREATE TABLE scraper_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scraper_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL,                 -- 'success', 'failed', 'healed', 'healing'
  item_count INTEGER,
  output TEXT,                          -- JSON output
  error TEXT,
  validation_errors TEXT,               -- JSON array of validation issues
  duration_ms INTEGER,
  llm_calls INTEGER DEFAULT 0,
  cache_hits INTEGER DEFAULT 0,
  llm_cost_usd REAL DEFAULT 0,
  healed INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (scraper_id) REFERENCES scrapers(id)
);

-- LLM response cache (content + schema + instruction → response)
CREATE TABLE llm_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cache_key TEXT UNIQUE NOT NULL,       -- SHA-256(content + schema + instruction)
  content_preview TEXT,                 -- First 200 chars for admin UI
  schema_preview TEXT,                  -- Schema summary for admin UI
  response TEXT NOT NULL,               -- Cached JSON response
  model TEXT NOT NULL,                  -- Model used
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

## API Endpoints

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/scraper` | POST | Tenant | Create new scraper (triggers Phase 1, SSE stream) |
| `/scraper` | GET | Tenant | List tenant's scrapers |
| `/scraper/:id` | GET | Tenant | Get scraper details + metrics + recent runs |
| `/scraper/:id` | DELETE | Tenant | Delete scraper + history |
| `/scraper/:id/run` | POST | Tenant | Execute scraper strategy (Phase 2) |
| `/scraper/:id/heal` | POST | Tenant | Force re-heal strategy |
| `/scraper/:id/strategy` | GET | Tenant | View generated strategy code |
| `/scraper/:id/strategy` | PUT | Tenant | Manually edit strategy code |
| `/scraper/:id/strategy/history` | GET | Tenant | View strategy version history |
| `/scraper/:id/runs` | GET | Tenant | List run history |
| `/admin/scraper/cache` | GET | Admin | View LLM response cache (admin page) |
| `/admin/scraper/cache/:id` | DELETE | Admin | Delete cache entry |
| `/admin/scraper/cache` | DELETE | Admin | Clear all cache |

### Request/Response Examples

**Create Scraper:**
```
POST /scraper
X-API-Key: tenant-key
Accept: text/event-stream

{
  "url": "https://company.com/careers",
  "prompt": "Extract all job vacancies with title, company, location, requirements, a 2-paragraph summary, and relevant tags",
  "name": "TechCorp Careers",
  "schema": {
    "type": "object",
    "properties": {
      "jobs": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "title": { "type": "string" },
            "company": { "type": "string" },
            "location": { "type": "string" },
            "description": { "type": "string" },
            "requirements": {
              "type": "array",
              "items": { "type": "string" }
            },
            "summary": { "type": "string" },
            "tags": {
              "type": "array",
              "items": { "type": "string" }
            }
          },
          "required": ["title", "company", "location", "description"]
        }
      }
    },
    "required": ["jobs"]
  },
  "config": {
    "maxPages": 5,
    "timeout": 120000,
    "vpn": "nl-ams-wg-003"
  }
}
```

**Response (SSE stream):**
```
event: status
data: {"phase":"navigating","message":"Opening https://company.com/careers..."}

event: thought
data: {"phase":"analyzing","message":"I see a listing page with 15 job cards. Each card has a title, location, and a link to a detail page. The links follow the pattern /careers/{slug}.","emotion":"curious"}

event: thought
data: {"phase":"analyzing","message":"All detail links match /careers/* — I can filter by URL pattern without needing LLM.","emotion":"confident"}

event: status
data: {"phase":"exploring","message":"Clicking into first job to analyze detail page structure..."}

event: thought
data: {"phase":"exploring","message":"The detail page has the full description in a <div class='job-content'> section. Title and location are clearly extractable via selectors, but requirements are in free-text — I'll use llm.extract() for those.","emotion":"focused"}

event: thought
data: {"phase":"exploring","message":"I notice there's a 'Next page' link with class .pagination-next. I'll use that for pagination.","emotion":"confident"}

event: status
data: {"phase":"generating","message":"Writing extraction strategy..."}

event: status
data: {"phase":"testing","message":"Testing strategy (attempt 1/3)..."}

event: thought
data: {"phase":"testing","message":"First run extracted 15 items from page 1. All have title and location. Running validation...","emotion":"hopeful"}

event: status
data: {"phase":"testing","message":"Extracted 15 items, validation passed!"}

event: complete
data: {"scraper_id":"scr_k7x9m2p4q1","strategy_id":"str_v3n8f5j2w6","items_found":15,"test_output":[...first 3 items...]}
```

**Run Scraper:**
```
POST /scraper/scr_k7x9m2p4q1/run
X-API-Key: tenant-key

{}
```

**Response (success with some errors — this is normal and valid):**
```json
{
  "run_id": 42,
  "scraper_id": "scr_k7x9m2p4q1",
  "strategy_id": "str_v3n8f5j2w6",
  "status": "success",
  "data": {
    "jobs": [
      { "title": "Senior Frontend Dev", "company": "TechCorp", "location": "Amsterdam", ... },
      { "title": "Backend Engineer", "company": "TechCorp", "location": "Rotterdam", ... }
    ]
  },
  "errors": [
    {
      "url": "https://company.com/careers/about-us",
      "source": "llm.extract",
      "message": "This page is an 'about us' page, not a job listing"
    },
    {
      "url": "https://company.com/careers/apply-general",
      "source": "llm.extract",
      "message": "This is a general application form, not a specific job posting"
    }
  ],
  "metadata": {
    "total_items": 12,
    "total_errors": 2,
    "pages_scraped": 3,
    "duration_ms": 45000,
    "llm_calls": 14,
    "cache_hits": 3,
    "estimated_cost_usd": 0.003
  }
}
```

Errors are **informational**, not a run failure. The LLM correctly rejected pages that
weren't job listings — this is good behavior. A run with 12 good jobs and 2 errors is a
solid success.

**Response (validation failure → auto-healed):**
```json
{
  "run_id": 43,
  "status": "healed",
  "data": {
    "jobs": [...]
  },
  "errors": [],
  "healing": {
    "tier": "quick",
    "reason": "Selectors .job-card changed to .vacancy-item",
    "new_strategy_id": "str_m4p2k8w1x3"
  },
  "metadata": { ... }
}
```

**Response (broken, needs manual fix):**
```json
{
  "run_id": 44,
  "status": "broken",
  "data": null,
  "error": "Strategy failed and auto-healing was unsuccessful after 3 attempts",
  "validation_errors": [
    { "type": "empty_results", "message": "No items extracted — data is empty" },
    { "type": "script_error", "message": "Timeout waiting for selector .careers-grid" }
  ]
}
```

**Edit Strategy:**
```
PUT /scraper/scr_k7x9m2p4q1/strategy
X-API-Key: tenant-key

{
  "strategy": "await page.goto('https://company.com/careers');\n// ... updated script"
}
```
