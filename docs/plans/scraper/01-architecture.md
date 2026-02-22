# Autonomous Scraper — Architecture

---

## System Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                        Client / JobNext                            │
│                                                                    │
│  POST /scraper { url, type, schema? }     POST /scraper/:id/run   │
│           │                                        │               │
└───────────┼────────────────────────────────────────┼───────────────┘
            │                                        │
            ▼                                        ▼
┌───────────────────────────┐   ┌────────────────────────────────────┐
│   PHASE 1: Generation     │   │   PHASE 2: Execution               │
│   (One-time, expensive)   │   │   (Repeated, cheap)                │
│                           │   │                                    │
│  ┌─────────────────────┐  │   │  ┌──────────────────────────────┐  │
│  │  scraperAgent.ts     │  │   │  │  scriptRunner.ts (existing)  │  │
│  │                     │  │   │  │                              │  │
│  │  1. Navigate to URL │  │   │  │  Runs stored Playwright      │  │
│  │  2. Read atree      │  │   │  │  script with extended        │  │
│  │  3. Analyze layout  │  │   │  │  sandbox (llm.* tools)       │  │
│  │  4. Detect patterns │  │   │  │                              │  │
│  │     - listing/grid  │  │   │  │  Script calls llm.extract()  │  │
│  │     - pagination    │  │   │  │  for cheap text→JSON         │  │
│  │     - detail links  │  │   │  │                              │  │
│  │  5. Generate script │  │   │  └──────────────┬───────────────┘  │
│  │  6. Test script     │  │   │                 │                   │
│  │  7. Validate output │  │   │                 ▼                   │
│  │  8. Store if valid  │  │   │  ┌──────────────────────────────┐  │
│  └─────────┬───────────┘  │   │  │  outputValidator.ts          │  │
│            │              │   │  │                              │  │
│            ▼              │   │  │  Validates against schema    │  │
│  ┌─────────────────────┐  │   │  │  Checks: non-empty, types,  │  │
│  │  scraperStore.ts     │  │   │  │  required fields, count     │  │
│  │  (SQLite)           │  │   │  └──────────────┬───────────────┘  │
│  │                     │  │   │                 │                   │
│  │  - script code      │  │   │        ┌────────┴────────┐         │
│  │  - output schema    │  │   │        │                 │         │
│  │  - page fingerprint │  │   │    valid ✓          invalid ✗      │
│  │  - run history      │  │   │        │                 │         │
│  └─────────────────────┘  │   │        ▼                 ▼         │
│                           │   │   Return JSON     PHASE 3: Heal    │
└───────────────────────────┘   └────────────────────────────────────┘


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
                    │     - Generate new script           │
                    │     - Update stored script           │
                    │                                     │
                    └─────────────────────────────────────┘
```

## Data Flow: Script Generation

```
User Request                         AI Agent Loop                              Output
────────────                         ──────────────                             ──────

POST /scraper                        ┌─── Step 1: Navigate ───────────┐
{ url, type: "jobs" }  ──────────>   │ page.goto(url)                 │
                                     │ wait for networkidle            │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 2: Observe ────────────┐
                                     │ getEnrichedSnapshot(page)      │
                                     │ → accessibility tree + refs    │
                                     │ Extract page markdown           │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 3: Analyze ────────────┐
                                     │ LLM identifies:                │
                                     │ - Page type (listing/single)   │
                                     │ - Item selectors               │
                                     │ - Pagination pattern           │
                                     │ - Detail page links            │
                                     │ - Data fields available        │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 4: Explore (optional) ─┐
                                     │ Click into a detail page       │
                                     │ Read detail page structure     │
                                     │ Go back to listing             │
                                     │ Check pagination (next page)   │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 5: Generate Script ────┐
                                     │ LLM writes Playwright script   │  ──> Stored in
                                     │ with llm.extract() calls       │      scraperStore
                                     │ Handles pagination loop        │
                                     │ Handles detail page visits     │
                                     └──────────────┬─────────────────┘
                                                    │
                                     ┌─── Step 6: Test & Validate ────┐
                                     │ Run generated script           │
                                     │ Check output against schema    │
                                     │ Fix if needed (up to 3 tries)  │
                                     └──────────────┬─────────────────┘
                                                    │
                                                    ▼
                                     { scraper_id, script, schema,
                                       test_output, fingerprint }
```

## Data Flow: Script Execution (Cheap Run)

```
POST /scraper/:id/run     ──>  Load script from store
                               ──>  scriptRunner.runScript(code, ...)
                                       │
                                       ├── page.goto(url)
                                       ├── page.$$('.job-card')        ← Pure Playwright (free)
                                       ├── page.getContent()           ← Existing service (free)
                                       ├── llm.extract(markdown, schema) ← GPT-5 Nano (~$0.0005)
                                       ├── llm.summarize(text, 100)    ← GPT-5 Nano (~$0.0002)
                                       ├── llm.generateTags(text)      ← GPT-5 Nano (~$0.0002)
                                       └── console.log(JSON.stringify(results))
                                       │
                               <──  { output: [...], duration }
                               ──>  Validate output against schema
                               ──>  Return results (or trigger heal)
```

## New Files

| File | Purpose |
|------|---------|
| `services/scraperAgent.ts` | Orchestrates Phase 1: script generation via agent loop |
| `services/scraperStore.ts` | SQLite persistence for scrapers, scripts, runs, fingerprints |
| `services/scraperHealer.ts` | Auto-healing: detect failures, patch scripts, regenerate |
| `services/llmTools.ts` | Cheap LLM tools injected into script sandbox (`llm.*`) |
| `services/outputValidator.ts` | Schema validation for scraper output |
| `routes/scraper.ts` | HTTP endpoints: `/scraper/*` |

## Modified Files

| File | Change |
|------|--------|
| `services/scriptRunner.ts` | Extend sandbox with `llm.*` globals |
| `services/cdpProxy.ts` | Register `/scraper/*` routes |
| `services/config.ts` | Add scraper-specific env vars |
| `services/types.ts` | Add scraper type definitions |

## Database Schema

```sql
-- Stored scrapers
CREATE TABLE scrapers (
  id TEXT PRIMARY KEY,                  -- 'scr_' + nanoid
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,                   -- Human-readable name
  url TEXT NOT NULL,                    -- Target URL
  type TEXT NOT NULL DEFAULT 'generic', -- 'jobs', 'products', 'articles', 'generic'
  script TEXT NOT NULL,                 -- Generated Playwright script
  output_schema TEXT,                   -- JSON Schema for expected output
  page_fingerprint TEXT,               -- Structural fingerprint for change detection
  config TEXT,                         -- JSON: { maxPages, timeout, vpn, ... }
  status TEXT NOT NULL DEFAULT 'active', -- 'active', 'healing', 'broken', 'disabled'
  heal_count INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_success_at INTEGER
);

-- Run history
CREATE TABLE scraper_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scraper_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL,                 -- 'success', 'failed', 'healed', 'healing'
  item_count INTEGER,
  output TEXT,                          -- JSON output (compressed for large results)
  error TEXT,
  duration_ms INTEGER,
  llm_calls INTEGER DEFAULT 0,
  llm_cost_usd REAL DEFAULT 0,
  healed INTEGER DEFAULT 0,            -- Was this run healed?
  created_at INTEGER NOT NULL,
  FOREIGN KEY (scraper_id) REFERENCES scrapers(id)
);

CREATE INDEX idx_scraper_runs_scraper ON scraper_runs(scraper_id, created_at DESC);
CREATE INDEX idx_scrapers_tenant ON scrapers(tenant_id);
```

## API Endpoints

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/scraper` | POST | Tenant | Create new scraper (triggers Phase 1) |
| `/scraper` | GET | Tenant | List tenant's scrapers |
| `/scraper/:id` | GET | Tenant | Get scraper details + recent runs |
| `/scraper/:id` | DELETE | Tenant | Delete scraper |
| `/scraper/:id/run` | POST | Tenant | Execute scraper (Phase 2) |
| `/scraper/:id/heal` | POST | Tenant | Force re-heal scraper |
| `/scraper/:id/script` | GET | Tenant | View generated script |
| `/scraper/:id/script` | PUT | Tenant | Manually update script |
| `/scraper/:id/runs` | GET | Tenant | List run history |

### Request/Response Examples

**Create Scraper:**
```
POST /scraper
X-API-Key: tenant-key

{
  "url": "https://company.com/careers",
  "type": "jobs",
  "name": "TechCorp Careers",
  "schema": {                          // Optional — inferred if omitted
    "title": "string",
    "company": "string",
    "location": "string",
    "description": "string",
    "requirements": "string[]",
    "tags": "string[]"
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
data: {"phase":"analyzing","message":"Navigating to URL..."}

event: status
data: {"phase":"analyzing","message":"Reading page structure..."}

event: status
data: {"phase":"generating","message":"Generating extraction script..."}

event: status
data: {"phase":"testing","message":"Testing script (attempt 1/3)..."}

event: status
data: {"phase":"testing","message":"Extracted 12 items, validating..."}

event: complete
data: {"scraper_id":"scr_abc123","items_found":12,"test_output":[...first 3 items...]}
```

**Run Scraper:**
```
POST /scraper/scr_abc123/run
X-API-Key: tenant-key

{}
```

**Response:**
```json
{
  "run_id": 42,
  "status": "success",
  "items": [...],
  "metadata": {
    "total_items": 12,
    "pages_scraped": 3,
    "duration_ms": 45000,
    "llm_calls": 14,
    "estimated_cost_usd": 0.003
  }
}
```
