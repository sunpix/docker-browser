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

## Detection: Three Layers

The system uses three layers of validation to detect problems:

### Layer 1: Agent-Written `validate()` Function

During strategy generation, the agent also writes a **custom validation function** that knows the specific output shape and can detect domain-specific errors.

```javascript
// Agent-generated validate() for a jobs scraper
function validate(output) {
  const errors = [];

  // Must have jobs array
  if (!output.jobs || !Array.isArray(output.jobs)) {
    errors.push({ type: 'missing_data', message: 'Output has no jobs array' });
    return { valid: false, errors };
  }

  // Must not be empty
  if (output.jobs.length === 0) {
    errors.push({ type: 'empty_results', message: 'Jobs array is empty' });
    return { valid: false, errors };
  }

  // Check for error items from llm.extract()
  const errorItems = output.jobs.filter(j => j._error);
  if (errorItems.length > output.jobs.length * 0.5) {
    errors.push({
      type: 'extraction_errors',
      message: `${errorItems.length}/${output.jobs.length} items are errors: ${errorItems[0].message}`,
    });
    return { valid: false, errors };
  }

  // Check required fields are populated
  const missingTitle = output.jobs.filter(j => !j._error && !j.title);
  if (missingTitle.length > output.jobs.length * 0.3) {
    errors.push({
      type: 'missing_fields',
      message: `${missingTitle.length} jobs missing title`,
    });
  }

  // Sanity check: titles should look like job titles, not error messages
  const suspiciousItems = output.jobs.filter(j =>
    j.title && (j.title.length > 200 || j.title.includes('<') || j.title === 'undefined')
  );
  if (suspiciousItems.length > 2) {
    errors.push({
      type: 'data_quality',
      message: `${suspiciousItems.length} items have suspicious titles`,
    });
  }

  return {
    valid: errors.filter(e => e.type !== 'data_quality').length === 0,
    errors,
  };
}
```

The agent writes this function because it understands the expected output shape better than a generic validator. It can check:
- Empty arrays
- `_error` items from `llm.extract()` failures
- Domain-specific sanity checks (job titles should be short, prices should be numbers, etc.)

### Layer 2: Schema Validation

The stored JSON Schema is checked against the output:

```
Script Output
     │
     ▼
┌─────────────────────────────────────────────┐
│            Schema Validation                 │
│                                             │
│  1. Parse check    — Is output valid JSON?  │
│  2. Schema check   — Does output match?     │
│  3. Required check — All required present?  │
│  4. Type check     — Correct types?         │
└──────────────────┬──────────────────────────┘
                   │
          ┌────────┴────────┐
          │                 │
       PASS ✓          FAIL ✗
```

### Layer 3: Historical Comparison

Compare current run to previous successful runs:

| Check | Condition | Severity | Action |
|-------|-----------|----------|--------|
| Count drop | Item count < 30% of last success | warning | Heal if < 10% |
| Count spike | Item count > 300% of last success | warning | Log only |
| New errors | Error items where there were none before | warning | Heal if > 50% errors |

### Validation Flow

```
Strategy Output
     │
     ├──> Layer 1: validate()     ──> { valid, errors }
     │
     ├──> Layer 2: Schema check   ──> { valid, errors }
     │
     ├──> Layer 3: History check  ──> { valid, warnings }
     │
     ▼
  ANY layer invalid? ──> Trigger healing
  ALL layers pass?   ──> Return results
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
│     - Validation errors from failed run                 │
│                                                         │
│  3. Ask medium LLM to patch the strategy                │
│     Model: GPT-4o-mini / Haiku                          │
│     See prompt below                                    │
│                                                         │
│  4. Run patched strategy                                │
│  5. Run validate() + schema check                       │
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

## Validation Errors
{validationErrors}

## Last Successful Output (sample)
```json
{lastSuccessfulOutput}
```

## Task
Update the strategy to work with the current page structure. The output format must
remain the same. Only change selectors, navigation logic, or extraction patterns as
needed. Keep all llm.extract() calls and their schemas intact.

Also update the validate() function if the output structure changed.

Return the updated strategy code, then --- on a new line, then the updated validate()
function.
```

### Tier 2: Full Regeneration (Expensive, ~$0.10–0.20)

When quick heal fails (page has fundamentally changed), fall back to running Phase 1 again with the original prompt and schema.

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

**Change level detection:**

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
    return { status: 'broken', error: 'Strategy is broken, requires manual fix' };
  }

  // Execute stored strategy
  const result = await runScript(scraper.strategy, timeout, sessionId, tenantId);
  const output = parseScriptOutput(result.output);

  // Layer 1: Agent-written validate()
  const customValidation = runValidateFunction(scraper.validate_fn, output);

  // Layer 2: Schema validation
  const schemaValidation = validateAgainstSchema(output, scraper.output_schema);

  // Layer 3: History comparison
  const historyValidation = compareWithHistory(scraperId, output);

  if (customValidation.valid && schemaValidation.valid) {
    // Success
    recordRun(scraperId, 'success', output, result.duration);
    return { status: 'success', ...output, metadata: { ... } };
  }

  // Combine all validation errors
  const allErrors = [
    ...customValidation.errors,
    ...schemaValidation.errors,
    ...historyValidation.warnings,
  ];

  // Attempt healing
  const healResult = await healScraper(scraperId, output, allErrors, tenantId);

  if (healResult.healed) {
    // Re-run with healed strategy
    const retryResult = await runScript(healResult.newStrategy, timeout, sessionId, tenantId);
    const retryOutput = parseScriptOutput(retryResult.output);
    // ... validate again, return if valid
  }

  return { status: 'failed', error: 'Healing unsuccessful', validation_errors: allErrors };
}
```

## `llm.extract()` Error Items as Healing Signal

When `llm.extract()` returns `{ _error: true, message: "..." }`, this is a strong signal that the page content doesn't match expectations. The validate function catches these:

```javascript
// In validate():
const errorItems = output.jobs.filter(j => j._error);
if (errorItems.length > output.jobs.length * 0.5) {
  // More than half of items are errors → the strategy is feeding
  // wrong content to llm.extract() → needs healing
  return { valid: false, errors: [{ type: 'extraction_errors', ... }] };
}
```

This creates a tight feedback loop:
1. Strategy extracts markdown from wrong section
2. `llm.extract()` sees irrelevant content, returns `_error`
3. `validate()` detects too many errors
4. Auto-healing fixes the selectors/content source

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
    "avg_duration_ms": 42000,
    "cache_hit_rate": 0.73
  }
}
```
