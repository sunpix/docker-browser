# LLM-Optimized Accessibility Tree — Complete Plan

**Status**: Plan | **Date**: 2026-02-22 | **Depends on**: `contentExtractor.ts` (`getEnrichedSnapshot()`)

## Problem

Native CDP `Accessibility.getFullAXTree` misses: spatial/position data, clickable `<div onclick>`/`cursor:pointer` elements, heading levels, placeholder text, viewport awareness, adjacent text context, iframe content, size control, single-child chain noise, and stale ref detection.

**Keep**: CDP a11y tree as primary source, role filtering (`KEEP_ROLES`/`SKIP_ROLES`), ref system (`e1`, `e2`...), state flags, URL extraction, CSS-selector scoping via `rootSelector`.

## Architecture: Three-Source Merge

```
CDP Session (parallel)
├── Accessibility.getFullAXTree   → Roles, names, states, semantic structure (small)
├── DOM.getDocument({depth:-1})   → Event listeners, data-* attrs, tag names, shadow DOM (medium)
└── DOMSnapshot.captureSnapshot   → Bounding boxes, visibility, viewport intersection (medium)
        ↓ merge by backendNodeId
    Enriched Node Tree
        ↓
    prune → flatten → filter → assignRefs
        ↓
    renderSnapshot() → trimToSize() → { snapshot, refMap, meta }
```

**Performance**: 3 parallel CDP calls, ~150-350ms total (vs 50-150ms current). Output typically 2-8KB (viewport mode).

### EnrichedNode Structure

```typescript
interface EnrichedNode {
  // A11y: axNodeId, role, name, value, description, level?, states (Set)
  // DOM: tagName, backendNodeId, attributes {placeholder,type,href,src,data-testid}, isClickable, isEditable
  // Snapshot: bounds? {x,y,width,height}, isVisible, isInViewport
  // Tree: children[], parent
  // Output: ref? (e1, e2...)
}
```

### Merge Steps

1. **buildAxTree()** — Parse AX nodes into EnrichedNode tree, wire parent-child via `childIds`
2. **enrichFromDOM()** — Match via `backendNodeId`, add tagName, attributes, clickability detection
3. **enrichFromSnapshot()** — Match via `backendNodeId` index alignment, add bounds, viewport intersection

## DOM Enrichment

### Clickability Detection

Catches: `<div onclick>`, `<tr>` with handlers, `cursor:pointer` elements, event delegation, `tabindex`, ARIA roles, `jsaction`, `contenteditable`. DOMSnapshot requests 5 computed styles (`display`, `visibility`, `opacity`, `cursor`, `pointer-events`); clickability uses `cursor` and `pointer-events`.

Detected clickable `generic` nodes get promoted: `isClickable=true`, assigned ref, displayed as `[clickable div]` or by semantic tag name (`row`, `cell`, `listitem`).

### Text Content

Contextual text inclusion — `[text]` lines as siblings to interactive elements, giving LLMs decision context (prices, descriptions). Rules: >2 chars, truncate at 150 chars, skip `<script>`/`<style>`/`<noscript>`, include near interactive elements in all modes, standalone text only in `full` mode.

### Additional Enrichments

- **Heading levels**: `[heading level=2]` from AX properties
- **Placeholders**: From AX properties or DOM attributes
- **Descriptions**: ARIA descriptions when different from name
- **Input types**: Notable types (`email`, `password`, `tel`, `url`, `number`, `date`, `file`, `search`, `color`)
- **Select options**: Up to 10 options shown, rest counted
- **Link URLs**: Relative for same-origin (saves tokens), full for cross-origin
- **Images**: Keep with meaningful alt text; skip decorative unless inside clickable element
- **Tables**: Preserve 2D structure; clickable rows get refs
- **ARIA live regions**: `[alert]`, `[status]`, `[log]` — shown at top of output

**NOT enriched**: CSS classes, inline styles, data-* (except testid), event listener details, shadow DOM (phase 2), SVG internals.

## Output Format (v2)

YAML-like indented text (Playwright MCP style), replacing v1 `[role ref] "name"`:

```
# Page Title
# https://example.com/products
# viewport: 1920x1080 | scroll: 0,2400 | snapshot: v3

! [alert] Your session expires in 5 minutes

- navigation "Main Menu":
  - link "Home" [e1] → /
  - link "Products" [e2] → /products
- main:
  - heading "Welcome" [level=1]
  - text: Find the best deals
  - searchbox "Search" [e4] placeholder="Type to search..." (focused)
  - button "Go" [e5]
  - list "Featured":
    - listitem:
      - link "MacBook Pro" [e6] → /products/macbook
      - text: $2,499 — 16" M3 Pro
      - button "Add to Cart" [e7]
```

**Syntax**: `- role "name" [ref] → url value="x" type=email placeholder="..." desc="..." (state1, state2)` | Children: 2-space indent | Containers: `role "name":` with colon | Text: `- text: content` | Alerts: `! [role] message`

### Modes

- **`viewport`** (default): Visible elements only + 200px margin. Scroll hints at footer: `--- scrollable: 800px above, 1200px below ---`
- **`full`**: Complete page tree, subject to `maxChars` trimming
- **`interactive`**: Flat list of actionable elements + headings only (~120 tokens for 10 elements)

### Size Control (maxChars default 50,000)

Progressive trimming cascade: 1) Remove `- text:` lines → 2) Collapse deep subtrees to `... (N children)` → 3) Shorten URLs → 4) Remove non-interactive landmarks → 5) Hard truncate with count.

## Viewport Filtering & Pruning

### Pipeline Order (matters — each step assumes previous output)

1. buildAxTree → 2. enrichFromDOM → 3. enrichFromSnapshot → 4. pruneEmpty → 5. flattenChains → 6. removeRedundantText → 7. filterViewport → 8. collapseRepeatingLists → 9. assignRefs → 10. renderSnapshot → 11. trimToSize

### Pruning Rules

- **Empty containers**: Remove if no ref, no name, no children, not StaticText
- **Single-child chains**: Collapse `generic > generic > link` → `link` (for roles: generic, none, group, presentation)
- **List dedup**: >10 same-structure items → show 10, collapse rest with count (refs still in refMap)
- **Redundant text**: Remove text matching parent's name exactly
- **Image noise**: Remove decorative/unnamed images unless inside clickable parent

**Refs assigned late (step 9)**: Sequential, dense, only for elements in output. Landmarks always kept (navigation, main, banner, etc.) even if partially offscreen. Headings always kept for structure.

**Expected reductions**: Empty containers 10-20%, flattening 5-15%, viewport 40-70%, redundant text 5-10%, list collapse varies up to 50%.

## Implementation

### Files

| Action | File | Change |
|--------|------|--------|
| Create | `services/snapshotBuilder.ts` | Core module: CDP calls, merge, prune, render (~400 lines) |
| Modify | `services/contentExtractor.ts` | Replace old `getEnrichedSnapshot()` with re-export from snapshotBuilder |
| Modify | `services/types.ts` | Add `SnapshotOptions`, update `EnrichedSnapshotResult` with `meta` |
| Modify | `services/cdpProxy.ts` | Pass `mode` and `maxChars` query params to content handler |

### API (backward compatible)

```
GET /get/content?format=atree&scope=...&mode=viewport|full|interactive&maxChars=50000
```

New `SnapshotOptions`: `{ rootSelector?, mode?, maxChars? }`. New `meta` field on result: `{ snapshotVersion, url, title, viewport, scroll, totalElements, renderedElements, truncated, mode }`.

### Key Implementation Details

- **Parallel CDP**: `Promise.all([getFullAXTree, getDocument({depth:-1, pierce:true}), captureSnapshot({computedStyles:['display','visibility','opacity','cursor','pointer-events'], includeDOMRects:true})])`
- **DOM lookup**: Flatten DOM tree into `Map<backendNodeId, DOMNode>` for O(1) enrichment (walks children, shadowRoots, contentDocument)
- **Bounds lookup**: DOMSnapshot parallel arrays — `layoutNodeIndex[i]` indexes into nodes, `bounds[i]` = `[x,y,w,h]`
- **Style lookup**: DOMSnapshot `layout.styles[i]` = string table indices per requested property
- **Snapshot versioning**: Module-level counter, enables stale ref detection (`throw Error('Stale ref')`)
- **Viewport info**: `page.evaluate(() => ({ viewport: {innerWidth, innerHeight}, scroll: {scrollX, scrollY} }))`

### Output Format Migration

Not a concern this is the first verison.

## Ref-to-Selector: Durable Script Export

**Problem**: Agent clicks `[e13]` during session — meaningless later. Solution: capture selector signals at snapshot time, generate Playwright locators for script export.

### Selector Durability Ranking

1. **Role+Name** (best): `getByRole('button', {name:'Submit'})` — survives CSS refactors, DOM restructuring
2. **Label**: `getByLabel('Email')` — survives layout changes
3. **Text**: `getByText('Welcome')` — survives structure changes
4. **Placeholder**: `getByPlaceholder('Search...')`
5. **Test ID**: `getByTestId('submit-btn')` — explicit contract
6. **Scoped role**: `getByRole('article',{name:'MacBook'}).getByRole('button',{name:'Buy'})`
7. **Semantic CSS**: `[data-action="submit"]`, `[name="email"]`
8. **Structural CSS**: `.btn-primary` — brittle
9. **Positional XPath**: `//div[3]/button[1]` — very brittle

### SelectorSignals (captured per ref at assignRefs time)

```typescript
interface SelectorSignals {
  // Tier 1: role, name, level, checked/disabled/expanded/pressed/selected
  // Tier 2: label, placeholder, altText, title
  // Tier 3: testId, name_attr, type
  // Tier 4: cssSelector (generated lazily at export time)
  // Tier 5: parentRole, parentName, nthOfType, siblingCount (disambiguation)
}
```

### Locator Generation Cascade

Try tiers 1→4 in order; stop at first unique match. For disambiguation (multiple "Delete" buttons): scope by nearest named ancestor → `getByRole('article',{name:'MacBook'}).getByRole('button',{name:'Delete'})` → fallback `.nth(N)`.

### Dynamic Text Handling

Names with numbers → regex: `getByRole('button', {name: /^Delete/})`. Strips dynamic parts (counts, dates).

### Session Recording & Script Generation

Each agent action records `RecordedAction`: type, ref, selectors, args, timestamp, snapshotVersion, pageUrl. `generateScript(actions)` converts to standalone Playwright: navigation comments, `fill()` for type-clear, `pressSequentially()` for type-append, proper navigation decisions (click for same-origin, goto for cross-origin).

### Export API

```
POST /sessions/:id/export  { format: "playwright"|"actions", verify: true }
→ { script, actions, selectors: {byRole, byLabel, cssSelector, unresolved}, warnings }
```

CSS selector generation (Tier 4) runs lazily at export time via `page.evaluate()` — too expensive for snapshot time.

## Content Selectors: Two-Container Pattern

**Insight**: Every index→detail scraper needs exactly 2 durable selectors:

1. **Link container** (index page) — parent element holding detail page links
2. **Content container** (detail page) — main element holding the text to extract

Everything else is `llm.extract()`. The selector finds WHERE, the LLM understands WHAT.

### Link Container Detection

**Signals** (from enriched tree): URL pattern (3+ links with same path structure — strongest), repeating sibling structure, inside `main` landmark, named container (list/table/region), not in nav/banner/footer.

**Algorithm**: Collect links → detect URL patterns (`/job/*`) → find lowest common ancestor → generate locator. Fallback: `a[href*="/job/"]` (URL patterns = routing concern, more stable than CSS).

### Content Container Detection

**Cascade**: `<main>` (85% of sites) → `<article>` → `h1.locator('..')` → Defuddle/Readability → `body`

### Generated Scraper Script

```javascript
// INDEX: collect URLs
const links = await page.getByRole('list', {name: /job|result/i}).getByRole('link').all();
const urls = links.filter(l => /\/job\//.test(l.href));

// DETAIL: extract content
for (const url of urls) {
  await page.goto(url);
  const text = await page.getByRole('main').innerText();
  const data = await llm.extract(text, schema);
  results.push({...data, url});
}
```

**2 selectors, low fragility** — both target structural landmarks. Auto-healing reduces to healing 2 container selectors max, not N field selectors.

### ScraperBlueprint

```typescript
interface ScraperBlueprint {
  index: { url, linkContainer: ContainerSelector, urlPattern, pagination? };
  detail: { contentContainer: ContainerSelector, extractionSchema };
}
interface ContainerSelector {
  primary: string;       // e.g., "page.getByRole('main')"
  fallbacks: string[];   // cascading alternatives
  method: 'innerText' | 'markdown' | 'atree';
}
```

## Scope

**In**: Enriched snapshot (3-source merge), LLM-optimized output format, viewport filtering, clickability detection, heading levels, placeholders, tree flattening, size control, versioned refs, modes (full/viewport/interactive).

**Out (future)**: Screenshots/vision, MCP server, agent execution engine, iframe cross-frame stitching, DOM mutation observation.
