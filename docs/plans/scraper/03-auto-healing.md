# Autonomous Scraper — Auto-Healing

> How the scraper detects broken scripts and automatically repairs them when websites change.

---

## The Problem

Websites change frequently: redesigns, new CSS frameworks, restructured HTML, different pagination, moved URLs. A generated Playwright script that worked yesterday may fail today because:

1. **Selectors broke** — `.job-card` became `.vacancy-item`
2. **Layout changed** — Grid→list, or cards→table
3. **Pagination changed** — Page numbers→infinite scroll, or URL pattern changed
4. **Content structure changed** — Different fields, moved elements
5. **URL/routing changed** — `/careers` → `/jobs`, SPA route changes

## Detection: When Does Healing Trigger?

The `outputValidator.ts` service runs after every script execution and checks:

```
Script Output
     │
     ▼
┌─────────────────────────────────────────────┐
│            Validation Checks                 │
│                                             │
│  1. Parse check    — Is output valid JSON?  │
│  2. Empty check    — Is items array empty?  │
│  3. Schema check   — Do items match schema? │
│  4. Count check    — Similar count to last  │
│                      successful run?         │
│  5. Quality check  — Are required fields    │
│                      populated (non-null)?   │
│  6. Error check    — Did script throw?      │
└──────────────────┬──────────────────────────┘
                   │
          ┌────────┴────────┐
          │                 │
       PASS ✓          FAIL ✗
          │                 │
     Return results    Trigger healing
```

### Validation Rules

```typescript
interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  severity: 'none' | 'warning' | 'error';
}

interface ValidationIssue {
  type: 'parse_error' | 'empty_results' | 'schema_mismatch' |
        'count_anomaly' | 'missing_fields' | 'script_error';
  message: string;
  severity: 'warning' | 'error';
}
```

**Rules:**

| Check | Condition | Severity | Action |
|-------|-----------|----------|--------|
| Parse error | Output is not valid JSON | error | Heal |
| Script error | Script threw an exception | error | Heal |
| Empty results | Items array is empty `[]` | error | Heal |
| Schema mismatch | Items don't match stored schema | error | Heal |
| Missing required fields | >50% of items lack required fields | error | Heal |
| Count drop | Item count < 30% of last success | warning | Heal if < 10% |
| Count spike | Item count > 300% of last success | warning | Log only |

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
│     - Original script                                   │
│     - Stored page fingerprint                           │
│     - Last successful output sample                     │
│     - Validation errors from failed run                 │
│                                                         │
│  3. Ask medium LLM to patch the script                  │
│     Model: GPT-4o-mini / Haiku                          │
│     Prompt: "Here's the current page and the script     │
│     that used to work. The script now fails with        │
│     these errors. Update the selectors/logic to match   │
│     the current page structure."                        │
│                                                         │
│  4. Run patched script                                  │
│  5. Validate output                                     │
│  6. If valid → save patched script + new fingerprint    │
│     If invalid → escalate to Tier 2                     │
└─────────────────────────────────────────────────────────┘
```

**LLM prompt for quick heal:**
```
You are a Playwright script repair assistant. A web scraping script has stopped working
because the target website changed its structure.

## Original Script (was working)
```javascript
{originalScript}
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
Update the script to work with the current page structure. The output format must remain
the same. Only change selectors, navigation logic, or extraction patterns as needed.

Return ONLY the updated script code, no explanation.
```

### Tier 2: Full Regeneration (Expensive, ~$0.10–0.20)

When quick heal fails (page has fundamentally changed), fall back to running Phase 1 again.

```
┌─────────────────────────────────────────────────────────┐
│                 Full Regeneration Flow                    │
│                                                         │
│  1. Load scraper config (url, type, schema)             │
│  2. Run Phase 1 agent (scraperAgent.ts)                 │
│     - Navigate to URL                                   │
│     - Analyze page structure                            │
│     - Generate new script                               │
│     - Test and validate                                 │
│  3. Replace stored script with new one                  │
│  4. Update fingerprint                                  │
│  5. Increment heal_count                                │
│  6. Return new run results                              │
└─────────────────────────────────────────────────────────┘
```

## Page Fingerprinting

A "fingerprint" captures the structural essence of a page, enabling quick change detection.

```typescript
interface PageFingerprint {
  url: string;
  title: string;
  // Structural signals
  headingStructure: string[];        // ['h1:Jobs', 'h2:Engineering', 'h2:Design', ...]
  interactiveElementCount: number;   // Total clickable/input elements
  linkCount: number;
  formCount: number;
  // Content signals
  listPatterns: {                    // Detected repeating structures
    selector: string;               // '.job-card', 'tr.vacancy', etc.
    count: number;                   // Number of items matching
    sampleText: string;             // First item's text (truncated)
  }[];
  // Hash
  structuralHash: string;           // SHA-256 of above (quick comparison)
}
```

**Fingerprint comparison:**
```typescript
function compareFingerprints(stored: PageFingerprint, current: PageFingerprint): ChangeLevel {
  // Same hash → no change
  if (stored.structuralHash === current.structuralHash) return 'none';

  // Check what changed
  const headingsChanged = stored.headingStructure.join(',') !== current.headingStructure.join(',');
  const listCountChanged = Math.abs(
    (stored.listPatterns[0]?.count || 0) - (current.listPatterns[0]?.count || 0)
  ) > 2;
  const listSelectorExists = current.listPatterns.some(
    p => stored.listPatterns.some(sp => sp.selector === p.selector)
  );

  if (!listSelectorExists) return 'major';    // Layout fundamentally changed
  if (headingsChanged && listCountChanged) return 'moderate';
  return 'minor';                              // Small selector/text changes
}
```

| Change Level | Quick Heal? | Full Regen? |
|-------------|-------------|-------------|
| `none` | No healing needed | — |
| `minor` | Yes, likely succeeds | — |
| `moderate` | Try first | Fall back if fails |
| `major` | Skip (waste of money) | Yes, directly |

## Healing Limits

To prevent infinite healing loops and cost spirals:

```typescript
const HEALING_LIMITS = {
  maxQuickHealAttempts: 2,     // Per failure event
  maxFullRegenAttempts: 1,     // Per failure event
  maxTotalHeals: 10,           // Lifetime per scraper
  cooldownMinutes: 60,         // Min time between heal attempts
  markBrokenAfter: 3,          // Consecutive failed heals → mark as 'broken'
};
```

**When a scraper is marked `broken`:**
1. Runs stop executing automatically
2. Tenant is notified (via API response + optional webhook)
3. Manual intervention needed: update script via `PUT /scraper/:id/script` or delete and recreate

## Implementation: `scraperHealer.ts`

```typescript
/**
 * Scraper Healer
 * Detects and repairs broken scraper scripts when websites change.
 */

export async function healScraper(
  scraperId: string,
  failedOutput: any,
  validationResult: ValidationResult,
  tenantId: string,
): Promise<HealResult> {
  const scraper = getScraper(scraperId);
  if (!scraper) throw new Error('Scraper not found');

  // Check healing limits
  if (scraper.heal_count >= HEALING_LIMITS.maxTotalHeals) {
    markScraperBroken(scraperId, 'Maximum healing attempts exceeded');
    return { healed: false, reason: 'max_heals_exceeded' };
  }

  const lastHeal = getLastHealAttempt(scraperId);
  if (lastHeal && Date.now() - lastHeal < HEALING_LIMITS.cooldownMinutes * 60000) {
    return { healed: false, reason: 'cooldown_active' };
  }

  // Get current page state
  const page = await getPage(tenantId, `heal-${scraperId}`);
  await page.goto(scraper.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  const currentFingerprint = await generateFingerprint(page);
  const storedFingerprint = JSON.parse(scraper.page_fingerprint || '{}');
  const changeLevel = compareFingerprints(storedFingerprint, currentFingerprint);

  // Tier 1: Quick Heal
  if (changeLevel !== 'major') {
    const quickResult = await quickHeal(scraper, page, validationResult, currentFingerprint);
    if (quickResult.success) {
      updateScraper(scraperId, {
        script: quickResult.patchedScript,
        page_fingerprint: JSON.stringify(currentFingerprint),
        heal_count: scraper.heal_count + 1,
        status: 'active',
      });
      return { healed: true, tier: 'quick', newScript: quickResult.patchedScript };
    }
  }

  // Tier 2: Full Regeneration
  const regenResult = await fullRegeneration(scraper, tenantId);
  if (regenResult.success) {
    updateScraper(scraperId, {
      script: regenResult.newScript,
      page_fingerprint: JSON.stringify(regenResult.fingerprint),
      output_schema: JSON.stringify(regenResult.schema),
      heal_count: scraper.heal_count + 1,
      status: 'active',
    });
    return { healed: true, tier: 'full', newScript: regenResult.newScript };
  }

  // Both tiers failed
  if (scraper.heal_count + 1 >= HEALING_LIMITS.markBrokenAfter) {
    markScraperBroken(scraperId, 'Consecutive healing failures');
  }

  return { healed: false, reason: 'all_tiers_failed' };
}
```

## Auto-Heal in the Run Flow

```typescript
// In the /scraper/:id/run handler:

async function handleScraperRun(scraperId: string, tenantId: string) {
  const scraper = getScraper(scraperId);

  // Execute stored script
  const result = await runScript(scraper.script, scraper.config.timeout, sessionId, tenantId);

  // Parse output
  const output = parseScriptOutput(result.output);

  // Validate
  const validation = validateOutput(output, JSON.parse(scraper.output_schema));

  if (validation.valid) {
    // Success — record run and return
    recordRun(scraperId, 'success', output, result.duration);
    updateScraper(scraperId, {
      last_run_at: Date.now(),
      last_success_at: Date.now(),
    });
    return { status: 'success', items: output, metadata: { ... } };
  }

  // Validation failed — attempt healing
  if (scraper.status === 'broken') {
    return { status: 'broken', error: 'Scraper is broken and requires manual intervention' };
  }

  const healResult = await healScraper(scraperId, output, validation, tenantId);

  if (healResult.healed) {
    // Re-run with healed script
    const retryResult = await runScript(healResult.newScript, scraper.config.timeout, sessionId, tenantId);
    const retryOutput = parseScriptOutput(retryResult.output);
    const retryValidation = validateOutput(retryOutput, JSON.parse(scraper.output_schema));

    if (retryValidation.valid) {
      recordRun(scraperId, 'healed', retryOutput, retryResult.duration);
      return { status: 'healed', items: retryOutput, metadata: { ... } };
    }
  }

  // Healing failed
  recordRun(scraperId, 'failed', null, result.duration, validation.issues);
  return { status: 'failed', error: 'Script failed and healing was unsuccessful', issues: validation.issues };
}
```

## Monitoring & Alerting

Track healing metrics for observability:

```json
{
  "scraper_id": "scr_abc123",
  "metrics": {
    "total_runs": 142,
    "successful_runs": 135,
    "healed_runs": 5,
    "failed_runs": 2,
    "total_heals": 3,
    "last_heal_at": "2026-02-20T14:30:00Z",
    "success_rate": 0.986,
    "avg_items_per_run": 12.3,
    "avg_duration_ms": 42000
  }
}
```

The `GET /scraper/:id` endpoint returns these metrics alongside the scraper details, letting JobNext (or any client) monitor scraper health and act on degradation.
