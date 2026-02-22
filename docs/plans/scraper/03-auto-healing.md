# Autonomous Scraper — Auto-Healing

> How the scraper detects broken strategies and automatically repairs them when websites change.

---

## The Problem

Websites change frequently: redesigns, new CSS frameworks, restructured HTML, different pagination, moved URLs. A generated strategy that worked yesterday may fail today because:

1. **Selectors broke** — `.job-card` became `.vacancy-item`
2. **Layout changed** — Grid→list, or cards→table
3. **Pagination changed** — Page numbers→infinite scroll, or URL pattern changed
4. **Content structure changed** — Different fields, moved elements
5. **URL/routing changed** — `/careers` → `/jobs`, SPA route changes

## Key Principle: Errors Are Not Failures

When a strategy visits 20 pages and `llm.extract()` returns `{ status: "error" }` for 3 of them, that's **normal and expected**. It means the LLM correctly identified that those pages (e.g., "about us", blog posts) don't contain the requested data. This is better than hallucinating fake data.

A run result like this is **valid and successful**:
```json
{
  "status": "success",
  "data": { "jobs": [... 17 items ...] },
  "errors": [
    { "url": ".../about-us", "message": "This is an about page, not a job listing" },
    { "url": ".../blog/update", "message": "This is a blog post" },
    { "url": ".../apply", "message": "General application form, not a specific job" }
  ]
}
```

**Healing triggers when the *data* is broken, not when there are errors alongside good data.**

## Detection: When Does Healing Actually Trigger?

### What IS a Problem (Trigger Healing)

| Condition | Why It's a Problem |
|-----------|--------------------|
| `data` is empty (zero items) | Strategy isn't extracting anything |
| Strategy threw an exception | Selectors/navigation broken |
| `data` items don't match schema at all | Wrong page or wrong structure |
| Data items have wrong types/gibberish | Content source changed |

### What is NOT a Problem (Do Not Trigger Healing)

| Condition | Why It's Fine |
|-----------|--------------------|
| Some `llm.extract()` calls returned errors | LLM correctly rejected non-matching pages |
| 3 out of 20 pages had errors | 17 good items is a great result |
| Item count is slightly different from last run | Websites add/remove listings |

### The Gray Zone (Monitor, Maybe Heal)

| Condition | Action |
|-----------|--------------------|
| Item count dropped to <30% of last success AND data is nearly empty | Heal |
| ALL `llm.extract()` calls returned errors (zero successes) | Heal — the strategy is feeding wrong content |
| >90% of attempts are errors with <2 good items | Heal — something systemic changed |

## Detection: Three Validation Layers

### Layer 1: Agent-Written `validate()` Function

During strategy generation, the agent writes a custom validation function that checks the **data quality** — not the absence of errors.

```javascript
// Agent-generated validate() for a jobs scraper
function validate(output) {
  const issues = [];

  // Must have data with jobs array
  if (!output.data || !output.data.jobs || !Array.isArray(output.data.jobs)) {
    issues.push({ type: 'missing_data', message: 'Output has no data.jobs array' });
    return { valid: false, issues };
  }

  const jobs = output.data.jobs;

  // Must have at least some items
  if (jobs.length === 0) {
    issues.push({ type: 'empty_results', message: 'data.jobs is empty — no items extracted' });
    return { valid: false, issues };
  }

  // Check that items look like actual job data (not garbage)
  const withTitle = jobs.filter(j => j.title && typeof j.title === 'string');
  if (withTitle.length < jobs.length * 0.5) {
    issues.push({
      type: 'data_quality',
      message: `Only ${withTitle.length}/${jobs.length} items have a title`,
    });
    return { valid: false, issues };
  }

  // Sanity: titles should look like job titles
  const suspicious = jobs.filter(j =>
    j.title && (j.title.length > 200 || j.title.includes('<') || j.title === 'undefined')
  );
  if (suspicious.length > jobs.length * 0.3) {
    issues.push({
      type: 'data_quality',
      message: `${suspicious.length} items have suspicious titles (too long or contain HTML)`,
    });
  }

  // Note: we do NOT check output.errors here!
  // Errors are informational — they mean the LLM correctly rejected non-matching pages.
  // That's good behavior, not a validation failure.

  return {
    valid: issues.filter(i => i.type !== 'data_quality' || issues.length > 1).length === 0,
    issues,
  };
}
```

**What validate() checks:**
- Is there data at all? (empty = heal)
- Do data items have the expected structure? (wrong shape = heal)
- Do data items look reasonable? (gibberish = heal)

**What validate() does NOT check:**
- Error count or error ratio (errors are informational)
- Whether every page succeeded (some rejections are expected)

### Layer 2: Schema Validation

The stored JSON Schema is checked against `output.data`:

```
output.data
     │
     ▼
┌─────────────────────────────────────────────┐
│            Schema Validation                 │
│                                             │
│  1. Parse check    — Is output valid JSON?  │
│  2. Schema check   — Does data match?       │
│  3. Required check — All required present?  │
│  4. Type check     — Correct types?         │
└──────────────────┬──────────────────────────┘
```

### Layer 3: Historical Comparison (Warning Only)

Compare current run to previous successful runs. These produce **warnings**, not automatic healing:

| Check | Condition | Action |
|-------|-----------|--------|
| Dramatic count drop | Items < 10% of last success AND items ≤ 1 | Heal |
| Moderate count drop | Items < 30% of last success | Warning in response |
| Count spike | Items > 300% of last success | Warning only |

### Validation Flow

```
Strategy Output
     │
     ├──> Layer 1: validate()     ──> { valid, issues }
     │    (checks DATA quality)
     │
     ├──> Layer 2: Schema check   ──> { valid, issues }
     │    (checks data STRUCTURE)
     │
     ├──> Layer 3: History check  ──> { warnings }
     │    (checks data COUNT)
     │
     ▼
  Layer 1 or 2 invalid? ──────────> Trigger healing
  Layer 3 dramatic drop + empty? ──> Trigger healing
  Everything else? ────────────────> Return results (with warnings if any)
```

## Healing Strategy: Two-Tier

### Tier 1: Quick Heal (Cheap, ~$0.02)

For when the page structure changed slightly (new class names, moved elements) but the overall layout is the same.

```
┌─────────────────────────────────────────────────────────┐
│                    Quick Heal Flow                       │
│                                                         │
│  1. Get current page state                              │
│     - Navigate to scraper URL                           │
│     - Get accessibility tree (atree)                    │
│     - Get markdown content                              │
│                                                         │
│  2. Load stored context                                 │
│     - Original strategy                                 │
│     - Stored page fingerprint                           │
│     - Last successful output sample                     │
│     - Validation issues from failed run                 │
│                                                         │
│  3. Ask medium LLM to patch the strategy                │
│     Model: GPT-4o-mini / Haiku                          │
│     See prompt below                                    │
│                                                         │
│  4. Run patched strategy                                │
│  5. Run validate() + schema check on output.data        │
│  6. If valid → save patched strategy + new fingerprint  │
│     If invalid → escalate to Tier 2                     │
└─────────────────────────────────────────────────────────┘
```

**LLM prompt for quick heal:**
```
You are a Playwright strategy repair assistant. A web scraping strategy has stopped
working because the target website changed its structure.

## Original Strategy (was working)
```javascript
{originalStrategy}
```

## Current Page Accessibility Tree
```
{currentAtree}
```

## Current Page Markdown (first 5000 chars)
```
{currentMarkdown}
```

## Validation Issues
{validationIssues}

## Last Successful Output (sample)
```json
{lastSuccessfulOutput}
```

## Task
Update the strategy to work with the current page structure. The output format must
remain the same. Only change selectors, navigation logic, or extraction patterns as
needed. Keep all llm.extract() calls and their schemas intact.

Also update the validate() function if the data structure changed.

Return the updated strategy code, then --- on a new line, then the updated validate()
function.
```

### Tier 2: Full Regeneration (Expensive, ~$0.10–0.20)

When quick heal fails (page has fundamentally changed), re-run Phase 1 with the original prompt and schema.

```
┌─────────────────────────────────────────────────────────┐
│                 Full Regeneration Flow                    │
│                                                         │
│  1. Load scraper config (url, prompt, schema)           │
│  2. Run Phase 1 agent (scraperAgent.ts)                 │
│     - Navigate to URL                                   │
│     - Analyze page structure                            │
│     - Generate new strategy + validate()                │
│     - Test and validate                                 │
│  3. Replace stored strategy with new one                │
│  4. New strategy_id assigned                            │
│  5. Update fingerprint                                  │
│  6. Save old strategy to history                        │
│  7. Increment heal_count                                │
│  8. Return new run results                              │
└─────────────────────────────────────────────────────────┘
```

## Page Fingerprinting

A "fingerprint" captures the structural essence of a page for quick change detection.

```typescript
interface PageFingerprint {
  url: string;
  title: string;
  headingStructure: string[];        // ['h1:Jobs', 'h2:Engineering', ...]
  interactiveElementCount: number;
  linkCount: number;
  formCount: number;
  listPatterns: {
    selector: string;               // '.job-card', 'tr.vacancy', etc.
    count: number;
    sampleText: string;
  }[];
  structuralHash: string;           // SHA-256 for quick comparison
}
```

| Change Level | Condition | Quick Heal? | Full Regen? |
|-------------|-----------|-------------|-------------|
| `none` | Same hash | No healing needed | — |
| `minor` | Same selectors, different content | Yes, likely succeeds | — |
| `moderate` | Some selectors changed | Try first | Fall back |
| `major` | Layout fundamentally different | Skip | Yes, directly |

## Healing Limits

Prevent infinite healing loops and cost spirals:

```typescript
const HEALING_LIMITS = {
  maxQuickHealAttempts: 2,     // Per failure event
  maxFullRegenAttempts: 1,     // Per failure event
  maxTotalHeals: 10,           // Lifetime per scraper
  cooldownMinutes: 60,         // Min time between heal attempts
  markBrokenAfter: 3,          // Consecutive failed heals → 'broken' status
};
```

**When a scraper is marked `broken`:**
1. Subsequent runs return `{ status: "broken" }` immediately
2. Admin/tenant must fix it: edit strategy via `PUT /scraper/:id/strategy` or delete and recreate
3. Setting status back to `active` via API re-enables runs

## Auto-Heal in the Run Flow

```typescript
async function handleScraperRun(scraperId: string, tenantId: string) {
  const scraper = getScraper(scraperId);
  if (scraper.status === 'broken') {
    return { status: 'broken', data: null, error: 'Strategy is broken, requires manual fix' };
  }

  // Execute stored strategy
  const result = await runScript(scraper.strategy, timeout, sessionId, tenantId);
  const output = parseScriptOutput(result.output);
  // output = { data: { jobs: [...] }, errors: [...], metadata: {...} }

  // Layer 1: Agent-written validate() — checks DATA quality
  const customValidation = runValidateFunction(scraper.validate_fn, output);

  // Layer 2: Schema validation — checks data STRUCTURE
  const schemaValidation = validateAgainstSchema(output.data, scraper.output_schema);

  // Layer 3: History comparison — checks data COUNT
  const historyCheck = compareWithHistory(scraperId, output.data);

  if (customValidation.valid && schemaValidation.valid) {
    // Success — even if there are errors in output.errors, that's fine
    recordRun(scraperId, 'success', output, result.duration);
    return {
      status: 'success',
      data: output.data,
      errors: output.errors || [],      // Informational, not a failure
      warnings: historyCheck.warnings,  // Count anomalies if any
      metadata: { ... },
    };
  }

  // Data is broken — attempt healing
  const allIssues = [...customValidation.issues, ...schemaValidation.issues];
  const healResult = await healScraper(scraperId, output, allIssues, tenantId);

  if (healResult.healed) {
    // Re-run with healed strategy
    const retryResult = await runScript(healResult.newStrategy, timeout, sessionId, tenantId);
    const retryOutput = parseScriptOutput(retryResult.output);
    // ... validate again, return if valid
  }

  return {
    status: 'failed',
    data: null,
    error: 'Healing unsuccessful',
    validation_errors: allIssues,
  };
}
```

## Monitoring

```json
{
  "scraper_id": "scr_k7x9m2p4q1",
  "status": "active",
  "strategy_id": "str_v3n8f5j2w6",
  "metrics": {
    "total_runs": 142,
    "successful_runs": 135,
    "healed_runs": 5,
    "failed_runs": 2,
    "total_heals": 3,
    "last_heal_at": "2026-02-20T14:30:00Z",
    "success_rate": 0.986,
    "avg_items_per_run": 12.3,
    "avg_errors_per_run": 2.1,
    "avg_duration_ms": 42000,
    "cache_hit_rate": 0.73
  }
}
```
