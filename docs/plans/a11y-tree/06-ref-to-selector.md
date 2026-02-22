# LLM-Optimized A11y Tree — Ref-to-Selector: From Agent Session to Durable Script

> How to convert ephemeral element refs (`e1`, `e2`, ...) from an interactive
> agent session into durable Playwright selectors that work without an LLM.

**Date**: 2026-02-22
**Status**: Plan
**Problem**: An agent session clicks `[e10]` — but `e10` is meaningless 5 seconds
later. How do we record what the agent did in a way that replays reliably?

---

## The Problem

During an interactive agent session:

```
Agent sees:  - button "Add to Cart" [e13]
Agent acts:  click(e13)
```

This works because `e13` resolves to a live DOM element via `refMap`. But if we
want to generate a Playwright script from this session — one that runs tomorrow
without an LLM — we need to replace `e13` with something durable:

```javascript
// ❌ This means nothing outside the session
click("e13")

// ✅ This works across page loads
await page.getByRole('button', { name: 'Add to Cart' }).click();
```

The challenge: **what selector do we generate, and how?**

---

## Selector Durability Ranking

Not all selectors are equally resilient to page changes. Based on research
across Playwright, Stagehand, Browser-Use, Healenium, and production testing:

| Rank | Strategy | Durability | Survives | Example |
|------|----------|-----------|----------|---------|
| 1 | **Role + Name** | Excellent | CSS refactors, DOM restructuring, framework upgrades | `getByRole('button', { name: 'Submit' })` |
| 2 | **Label association** | Excellent | Layout changes, class renames | `getByLabel('Email address')` |
| 3 | **Text content** | Very good | Structure changes, class renames | `getByText('Welcome back')` |
| 4 | **Placeholder** | Good | Structure changes | `getByPlaceholder('Search...')` |
| 5 | **Test ID** | Good (if maintained) | Everything (explicit contract) | `getByTestId('submit-btn')` |
| 6 | **Scoped role** | Very good | Most changes | `getByRole('article', { name: 'MacBook' }).getByRole('button', { name: 'Buy' })` |
| 7 | **Semantic CSS** | Moderate | Minor changes | `[data-action="submit"]`, `[name="email"]` |
| 8 | **Structural CSS** | Brittle | Almost nothing | `.btn-primary.submit-form` |
| 9 | **Positional XPath** | Very brittle | Nothing | `//div[3]/button[1]` |

**Key insight from Playwright's own codegen**: It tries `getByRole` first, then
`getByText`, `getByLabel`, `getByPlaceholder`, `getByAltText`, `getByTitle`,
`getByTestId`, then CSS, then XPath — in that exact order. This is no accident.
Role+name selectors query the accessibility tree, which is **the same data our
enriched snapshot already has**.

---

## The Solution: Capture Selector Signals at Snapshot Time

We already have all the data we need in the enriched snapshot. Each `EnrichedNode`
contains role, name, value, states, placeholder, tag, attributes, and bounds.
The trick is to **generate durable selectors at the time we assign refs**, storing
them alongside the ref in the `refMap`.

### Extended RefMap Entry

```typescript
interface RefEntry {
  // Existing
  role: string;
  name: string;
  value: string;
  nodeId: string;
  backendDOMNodeId: number;
  bounds?: { x: number; y: number; width: number; height: number };

  // New: selector signals for script generation
  selectors: SelectorSignals;
}

interface SelectorSignals {
  // Tier 1: Accessibility-based (most durable)
  role?: string;               // ARIA role
  name?: string;               // Computed accessible name
  level?: number;              // Heading level
  checked?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  pressed?: boolean;
  selected?: boolean;

  // Tier 2: Label/text-based
  label?: string;              // Associated <label> text
  placeholder?: string;        // Input placeholder
  altText?: string;            // Image alt text
  title?: string;              // Element title attribute

  // Tier 3: Attribute-based
  testId?: string;             // data-testid
  name_attr?: string;          // name="..." attribute (for form fields)
  type?: string;               // input type

  // Tier 4: CSS fallback
  cssSelector?: string;        // Shortest unique CSS selector

  // Tier 5: Structural context (for disambiguation)
  parentRole?: string;         // Parent's role
  parentName?: string;         // Parent's accessible name
  nthOfType?: number;          // Position among same-role siblings (1-based)
  siblingCount?: number;       // Total same-role siblings
}
```

### Generation at Snapshot Time

When `assignRefs()` runs (step 9 in the pipeline), it also captures selector
signals for each interactive element:

```typescript
function assignRefs(roots: EnrichedNode[]): Map<string, RefEntry> {
  const refMap = new Map<string, RefEntry>();
  let counter = 0;

  function walk(node: EnrichedNode) {
    if (isInteractive(node)) {
      const ref = `e${++counter}`;
      node.ref = ref;

      refMap.set(ref, {
        role: node.role,
        name: node.name,
        value: node.value,
        nodeId: node.axNodeId,
        backendDOMNodeId: node.backendNodeId,
        bounds: node.bounds,
        selectors: buildSelectorSignals(node),
      });
    }

    for (const child of node.children) walk(child);
  }

  for (const root of roots) walk(root);
  return refMap;
}

function buildSelectorSignals(node: EnrichedNode): SelectorSignals {
  return {
    // Tier 1
    role: node.role !== 'generic' ? node.role : undefined,
    name: node.name || undefined,
    level: node.level,
    checked: node.states.has('checked') ? true : undefined,
    disabled: node.states.has('disabled') ? true : undefined,
    expanded: node.states.has('expanded') ? true : undefined,
    pressed: node.states.has('pressed') ? true : undefined,
    selected: node.states.has('selected') ? true : undefined,

    // Tier 2
    label: node.labelText || undefined,
    placeholder: node.attributes.placeholder || undefined,
    altText: node.role === 'image' ? node.name : undefined,
    title: node.attributes.title || undefined,

    // Tier 3
    testId: node.attributes['data-testid'] || undefined,
    name_attr: node.attributes.name || undefined,
    type: node.attributes.type || undefined,

    // Tier 4: generated separately (see below)
    cssSelector: undefined,

    // Tier 5: structural context
    parentRole: node.parent?.role !== 'generic' ? node.parent?.role : undefined,
    parentName: node.parent?.name || undefined,
    nthOfType: computeNthOfType(node),
    siblingCount: countSameRoleSiblings(node),
  };
}
```

---

## Selector Generation: The Cascade

Given a `SelectorSignals` bundle, generate the best Playwright locator string.
Try each tier in order; stop at the first one that produces a **unique** match.

```typescript
function generateLocator(signals: SelectorSignals): string {
  const candidates: { locator: string; tier: number }[] = [];

  // Tier 1: Role + Name (the gold standard)
  if (signals.role && signals.name) {
    const opts: Record<string, any> = { name: signals.name };
    if (signals.level !== undefined) opts.level = signals.level;
    // Don't include transient states (checked, expanded) — they change at runtime
    candidates.push({
      locator: `page.getByRole('${signals.role}', ${JSON.stringify(opts)})`,
      tier: 1,
    });
  }

  // Tier 1b: Role only (if name is empty but role is specific enough)
  if (signals.role && !signals.name && signals.siblingCount === 1) {
    candidates.push({
      locator: `page.getByRole('${signals.role}')`,
      tier: 1,
    });
  }

  // Tier 2a: Label
  if (signals.label) {
    candidates.push({
      locator: `page.getByLabel('${escape(signals.label)}')`,
      tier: 2,
    });
  }

  // Tier 2b: Placeholder
  if (signals.placeholder) {
    candidates.push({
      locator: `page.getByPlaceholder('${escape(signals.placeholder)}')`,
      tier: 2,
    });
  }

  // Tier 2c: Alt text (images)
  if (signals.altText) {
    candidates.push({
      locator: `page.getByAltText('${escape(signals.altText)}')`,
      tier: 2,
    });
  }

  // Tier 2d: Title
  if (signals.title) {
    candidates.push({
      locator: `page.getByTitle('${escape(signals.title)}')`,
      tier: 2,
    });
  }

  // Tier 3a: Test ID
  if (signals.testId) {
    candidates.push({
      locator: `page.getByTestId('${escape(signals.testId)}')`,
      tier: 3,
    });
  }

  // Tier 3b: Name attribute (forms)
  if (signals.name_attr) {
    candidates.push({
      locator: `page.locator('[name="${escape(signals.name_attr)}"]')`,
      tier: 3,
    });
  }

  // Tier 4: CSS selector (generated, unique)
  if (signals.cssSelector) {
    candidates.push({
      locator: `page.locator('${escape(signals.cssSelector)}')`,
      tier: 4,
    });
  }

  // Return the best candidate (lowest tier = most durable)
  return candidates[0]?.locator || `page.locator('/* NO SELECTOR FOUND */')`;
}
```

### Disambiguation: When Role+Name Is Not Unique

The most common problem: multiple "Delete" buttons, multiple "Add to Cart" buttons.
When `getByRole('button', { name: 'Delete' })` would match 5 elements, we need
to scope it.

**Strategy: Scope by nearest named ancestor**

```typescript
function generateScopedLocator(signals: SelectorSignals): string {
  const baseLocator = generateRoleLocator(signals);

  if (signals.siblingCount && signals.siblingCount > 1) {
    // Multiple elements with same role+name — scope by parent
    if (signals.parentRole && signals.parentName) {
      // Best: scope by semantic parent
      return `page.getByRole('${signals.parentRole}', { name: '${escape(signals.parentName)}' }).getByRole('${signals.role}', { name: '${escape(signals.name)}' })`;
    }

    if (signals.nthOfType !== undefined) {
      // Fallback: nth match (less durable but unambiguous)
      return `${baseLocator}.nth(${signals.nthOfType - 1})`;
    }
  }

  return baseLocator;
}
```

**Example output:**

```javascript
// Unique — simple
await page.getByRole('button', { name: 'Submit' }).click();

// Ambiguous — scoped by parent
await page.getByRole('article', { name: 'MacBook Pro' })
  .getByRole('button', { name: 'Add to Cart' }).click();

// Ambiguous, no named parent — nth fallback
await page.getByRole('button', { name: 'Delete' }).nth(2).click();
```

---

## CSS Selector Generation (Tier 4 Fallback)

For elements without accessible names (clickable divs, custom widgets),
we need a CSS fallback. Generate the shortest unique CSS selector from
the DOM data we already have.

### Algorithm (Based on `@medv/finder`)

```typescript
function generateCssSelector(node: EnrichedNode, domLookup: Map<number, DOMNode>): string {
  const domNode = domLookup.get(node.backendNodeId);
  if (!domNode) return '';

  // Priority order (penalty score determines preference)
  const strategies = [
    // 1. ID (most specific, penalty=0)
    () => domNode.id ? `#${CSS.escape(domNode.id)}` : null,

    // 2. data-testid (explicit contract, penalty=1)
    () => node.attributes['data-testid']
      ? `[data-testid="${node.attributes['data-testid']}"]` : null,

    // 3. name attribute (forms, penalty=2)
    () => node.attributes.name
      ? `${node.tagName}[name="${node.attributes.name}"]` : null,

    // 4. Tag + unique class combo (penalty=3)
    () => {
      const classes = domNode.classList || [];
      for (const cls of classes) {
        const sel = `${node.tagName}.${CSS.escape(cls)}`;
        // Would need to verify uniqueness
        return sel;
      }
      return null;
    },

    // 5. Tag + nth-of-type in parent (penalty=10)
    () => {
      if (node.nthOfType !== undefined) {
        return `${node.tagName}:nth-of-type(${node.nthOfType})`;
      }
      return null;
    },
  ];

  for (const strategy of strategies) {
    const sel = strategy();
    if (sel) return sel;
  }

  return '';
}
```

We do NOT run this during snapshot generation (too expensive — needs
`querySelectorAll` uniqueness checks). Instead, CSS selectors are generated
lazily when a script is exported. See "When to Generate" below.

---

## Recording an Agent Session

### Session Action Log

During an interactive session, every agent action is recorded with the
ref's selector signals:

```typescript
interface RecordedAction {
  type: 'click' | 'type' | 'select' | 'navigate' | 'scroll' | 'wait';
  ref?: string;                    // e.g., 'e13'
  selectors?: SelectorSignals;     // Captured at action time from refMap
  args?: {
    text?: string;                 // For type actions
    url?: string;                  // For navigate actions
    direction?: string;            // For scroll actions
    values?: string[];             // For select actions
  };
  timestamp: number;
  snapshotVersion: number;
  pageUrl: string;
  pageTitle: string;
}

// Maintained per agent session
const actionLog: RecordedAction[] = [];
```

### Capturing on Action

When the agent executes an action:

```typescript
async function executeAction(action: AgentAction, refMap: Map<string, RefEntry>): Promise<void> {
  const entry = refMap.get(action.ref);
  if (!entry) throw new Error(`Stale ref: ${action.ref}`);

  // Record the action with full selector signals
  actionLog.push({
    type: action.type,
    ref: action.ref,
    selectors: entry.selectors,
    args: action.args,
    timestamp: Date.now(),
    snapshotVersion: currentSnapshotVersion,
    pageUrl: page.url(),
    pageTitle: await page.title(),
  });

  // Execute the action via CDP/Playwright
  await performAction(action, entry);
}
```

---

## Script Generation from Action Log

### The Generator

Convert the action log into a standalone Playwright script:

```typescript
function generateScript(actions: RecordedAction[]): string {
  const lines: string[] = [
    `// Auto-generated from agent session`,
    `// Generated: ${new Date().toISOString()}`,
    ``,
  ];

  let lastUrl = '';

  for (const action of actions) {
    // Add navigation context as comments
    if (action.pageUrl !== lastUrl) {
      lines.push(`// Page: ${action.pageTitle}`);
      lastUrl = action.pageUrl;
    }

    const locator = generateLocator(action.selectors);

    switch (action.type) {
      case 'navigate':
        lines.push(`await page.goto('${action.args.url}', { waitUntil: 'domcontentloaded' });`);
        break;

      case 'click':
        lines.push(`await ${locator}.click();`);
        break;

      case 'type':
        if (action.args.clear) {
          lines.push(`await ${locator}.fill('${escape(action.args.text)}');`);
        } else {
          lines.push(`await ${locator}.pressSequentially('${escape(action.args.text)}');`);
        }
        break;

      case 'select':
        lines.push(`await ${locator}.selectOption(${JSON.stringify(action.args.values)});`);
        break;

      case 'scroll':
        lines.push(`await page.mouse.wheel(0, ${action.args.direction === 'down' ? 500 : -500});`);
        break;

      case 'wait':
        if (action.args.text) {
          lines.push(`await page.getByText('${escape(action.args.text)}').waitFor();`);
        } else {
          lines.push(`await page.waitForTimeout(${action.args.time || 1000});`);
        }
        break;
    }
  }

  return lines.join('\n');
}
```

### Example: Agent Session → Generated Script

**Agent session (what the LLM sees and does):**

```
Snapshot v1:
- searchbox "Job title" [e5] placeholder="Search jobs..."
- button "Search" [e6]

Action: type(e5, "senior developer", clear=true)
Action: click(e6)

Snapshot v2:
- heading "Results for senior developer" [level=1]
- list "Job Results":
  - listitem:
    - link "Senior Full-Stack Developer" [e12] → /job/12345
    - text: Acme Corp — Amsterdam — $95k-120k

Action: click(e12)

Snapshot v3:
- heading "Senior Full-Stack Developer" [level=1]
- button "Apply Now" [e20]

Action: click(e20)
```

**Generated Playwright script:**

```javascript
// Auto-generated from agent session
// Generated: 2026-02-22T14:30:00.000Z

// Page: TechJobs — Job Search
await page.getByRole('searchbox', { name: 'Job title' }).fill('senior developer');
await page.getByRole('button', { name: 'Search' }).click();

// Page: Results for senior developer — TechJobs
await page.getByRole('link', { name: 'Senior Full-Stack Developer' }).click();

// Page: Senior Full-Stack Developer — TechJobs
await page.getByRole('button', { name: 'Apply Now' }).click();
```

No refs. No CSS selectors. Pure accessibility-based locators derived from the
same data the agent already had.

---

## Uniqueness Verification

The selector generator must verify that each generated locator matches exactly
one element. This happens at script generation time (not during the session).

### Strategy: Test in Browser

```typescript
async function verifyAndRefineLocator(
  page: Page,
  signals: SelectorSignals,
): Promise<string> {
  // Try each tier
  const candidates = generateAllCandidates(signals);

  for (const { locator, tier } of candidates) {
    try {
      const count = await page.locator(locatorToSelector(locator)).count();

      if (count === 1) {
        return locator;  // Unique match — use it
      }

      if (count > 1 && tier <= 2) {
        // Multiple matches with a good selector — try scoping
        const scoped = await tryScopedLocator(page, signals);
        if (scoped) return scoped;
      }

      // count === 0: selector doesn't match — try next tier
    } catch {
      continue;
    }
  }

  // Nothing worked — emit with a warning comment
  return `page.locator('/* MANUAL: ${signals.role} "${signals.name}" — no unique selector found */')`;
}
```

### Scoped Locator Resolution

When `getByRole('button', { name: 'Delete' })` matches 5 elements:

```typescript
async function tryScopedLocator(
  page: Page,
  signals: SelectorSignals,
): Promise<string | null> {
  // Strategy 1: Scope by named parent
  if (signals.parentRole && signals.parentName) {
    const parentLoc = `page.getByRole('${signals.parentRole}', { name: '${escape(signals.parentName)}' })`;
    const childLoc = `.getByRole('${signals.role}', { name: '${escape(signals.name)}' })`;
    const combined = parentLoc + childLoc;

    const count = await page.locator(locatorToSelector(combined)).count();
    if (count === 1) return combined;
  }

  // Strategy 2: Filter by adjacent text
  // Use text near the element (e.g., product name next to "Add to Cart")
  // This is captured as contextText in the enriched tree
  if (signals.contextText) {
    const loc = `page.getByRole('${signals.role}', { name: '${escape(signals.name)}' })`;
    const filtered = `page.locator(':has-text("${escape(signals.contextText)}")').${loc.replace('page.', '')}`;
    // ... verify uniqueness
  }

  // Strategy 3: nth fallback (least durable but always works)
  if (signals.nthOfType !== undefined) {
    return `page.getByRole('${signals.role}', { name: '${escape(signals.name)}' }).nth(${signals.nthOfType - 1})`;
  }

  return null;
}
```

---

## Handling Edge Cases

### Elements Without Accessible Names

Some interactive elements lack names (icon buttons, unlabeled inputs):

```
- clickable [e15]         ← div with cursor:pointer, no text
- button [e16]            ← <button> with only an SVG icon inside
```

**Fallback cascade for nameless elements:**

| Approach | Example |
|----------|---------|
| `aria-label` (might exist on DOM but not in a11y name) | `page.locator('[aria-label="Close"]')` |
| `title` attribute | `page.getByTitle('Close dialog')` |
| Parent scoping | `page.getByRole('dialog').getByRole('button').first()` |
| CSS selector | `page.locator('button.close-icon')` |
| Positional | `page.getByRole('button').nth(3)` |

### Dynamic Text (Counters, Timestamps)

Names that include dynamic content:

```
- button "Delete (3 selected)" [e10]
- link "Results: 142 jobs" [e11]
```

**Strategy: Use regex matching**

```javascript
// Instead of exact match:
await page.getByRole('button', { name: 'Delete (3 selected)' }).click();

// Use regex for the stable part:
await page.getByRole('button', { name: /^Delete/ }).click();
```

The generator detects common dynamic patterns (numbers, dates, counts)
and converts to regex:

```typescript
function stabilizeName(name: string): string | RegExp {
  // Detect patterns: "Delete (N selected)", "Results: N jobs"
  const dynamic = name.replace(/\d+/g, '\\d+');
  if (dynamic !== name.replace(/\d+/g, 'N')) {
    // Name contains numbers — likely dynamic
    return new RegExp('^' + escapeRegex(name.replace(/\d+/g, '')) .trim());
  }
  return name;
}
```

### Page Navigation Between Actions

When the agent navigates between pages, the script needs explicit navigation:

```javascript
// Agent clicked a link — but the script should use goto for reliability
await page.goto('https://techjobs.example.com/job/12345', { waitUntil: 'domcontentloaded' });
```

**Decision logic:**

```typescript
function shouldUseGoto(action: RecordedAction, prevAction: RecordedAction): boolean {
  // If the agent clicked a link and ended up on a different page,
  // the script can either:
  // a) Reproduce the click (more realistic, but depends on the link selector)
  // b) Use goto (more reliable, but skips client-side routing)

  // Prefer click for same-origin navigation (SPA-friendly)
  // Prefer goto for cross-origin navigation
  const sameOrigin = new URL(action.pageUrl).origin === new URL(prevAction.pageUrl).origin;
  return !sameOrigin;
}
```

---

## Integration with Scraper Plans

The scraper system (docs/plans/scraper/) generates strategies via an AI agent.
Currently, the agent writes raw CSS selectors:

```javascript
// Current: agent-generated script with CSS selectors
const jobs = await page.$$('.job-card');
for (const job of jobs) {
  const title = await job.$eval('h2', el => el.textContent);
}
```

**With ref-to-selector, the agent can instead record its actions and emit:**

```javascript
// Generated: accessibility-based selectors
const jobs = await page.getByRole('listitem').all();
for (const job of jobs) {
  const title = await job.getByRole('heading', { level: 2 }).textContent();
}
```

This is **significantly more durable** for auto-healing:
- CSS `.job-card` breaks when the class changes
- `getByRole('listitem')` survives because the semantic structure rarely changes
- When it does change, the accessible name provides enough context for the
  healing LLM to understand what moved

### Two-Mode Strategy Generation

The scraper agent should generate strategies in two phases:

```
Phase 1: Interactive exploration (uses refs)
  Agent navigates, clicks, reads atree
  Each action recorded with selector signals

Phase 2: Script export (uses locators)
  Action log → generateScript()
  Verify each locator against live page
  Emit standalone Playwright script
```

The generated script is what gets stored in `scraperStore` and re-executed
cheaply. When it breaks, auto-healing patches the locators, not the refs.

---

## API Surface

### New Endpoint: Export Session Script

```
POST /sessions/:id/export
X-API-Key: tenant-key

{
  "format": "playwright",       // or "actions" for raw action log
  "verify": true                // test selectors against live page
}
```

Response:

```json
{
  "script": "await page.getByRole('searchbox', { name: 'Job title' }).fill('senior developer');\n...",
  "actions": 5,
  "selectors": {
    "byRole": 4,
    "byLabel": 1,
    "cssSelector": 0,
    "unresolved": 0
  },
  "warnings": []
}
```

### Script Available in `refMap`

The `refMap` returned by `getEnrichedSnapshot()` now includes `selectors` on
each entry. Any consumer (dashboard, scraper agent, script generator) can
call `generateLocator(entry.selectors)` to get a durable selector.

---

## Implementation Notes

### What to Build

| Component | Location | Purpose |
|-----------|----------|---------|
| `SelectorSignals` capture | `snapshotBuilder.ts` | Populate signals during `assignRefs()` |
| `generateLocator()` | `selectorGenerator.ts` (new) | Convert signals → Playwright locator string |
| `RecordedAction` log | `agentSession.ts` (new, future) | Record actions with signals during session |
| `generateScript()` | `selectorGenerator.ts` | Convert action log → Playwright script |
| Uniqueness verification | `selectorGenerator.ts` | Test generated locators against live page |
| Export endpoint | `routes/sessions.ts` | `POST /sessions/:id/export` |

### What We Already Have

All the data needed for Tier 1-3 selectors is **already in the enriched
snapshot** from the a11y-tree plan:

- `role` → `getByRole`
- `name` (computed accessible name) → `getByRole` name option
- `level` → heading level option
- `placeholder` → `getByPlaceholder`
- `label` (from DOM enrichment) → `getByLabel`
- `attributes.title` → `getByTitle`
- `attributes['data-testid']` → `getByTestId`
- `attributes.name` → `[name="..."]` CSS

No additional CDP calls needed. The three-source merge from `01-architecture.md`
provides everything.

### CSS Selector Generation (Tier 4)

For the CSS fallback, we need to run JavaScript in the page context to
verify uniqueness. This is done lazily at export time, not at snapshot time:

```typescript
async function generateCssSelectorInPage(page: Page, backendNodeId: number): Promise<string> {
  return await page.evaluate(({ nodeId }) => {
    // Use a minimal finder algorithm injected into the page
    // (or the existing finder library)
    const node = document.querySelector(`[data-backend-id="${nodeId}"]`);
    if (!node) return '';
    return window.__generateCssSelector(node);  // Injected utility
  }, { nodeId: backendNodeId });
}
```

---

## Summary: Why This Works

1. **The data is already there** — enriched snapshot has role, name, label,
   placeholder, attributes on every interactive element
2. **Playwright's own priority** — we follow the exact same cascade that
   Playwright Codegen uses, because it's proven most durable
3. **No extra cost** — selector signals are captured during snapshot
   generation, not via additional CDP calls
4. **Graceful degradation** — role+name covers ~80% of elements; label
   and placeholder cover ~15% more; CSS fallback handles the remaining ~5%
5. **Self-healing compatible** — when a script breaks, the healing LLM
   can see both the failing locator AND the current atree, and generate
   a new locator using the same cascade
6. **Agent sessions become reproducible** — the agent explores and acts
   using ephemeral refs, but the recording captures durable locator data
   at every step, ready for export as a standalone script
