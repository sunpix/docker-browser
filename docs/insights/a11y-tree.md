# LLM-Optimized Accessibility Tree — Implementation Insights

## Why Accessibility Trees for LLMs

Browser accessibility trees are the best page representation for LLM agents. They provide semantic structure (roles, names, states) without the noise of raw HTML (classes, styles, scripts, layout divs). An LLM reading an a11y tree can understand what elements exist, what they do, and how to interact with them — which is exactly what an agent needs.

The native CDP `Accessibility.getFullAXTree` gets you 70% of the way there, but has critical blind spots that make it insufficient for autonomous agents.

## What CDP's Accessibility API Misses

### 1. Clickable non-semantic elements

The web is full of `<div onclick="...">` and `<span style="cursor:pointer">` elements that function as buttons but have no ARIA role. The a11y tree reports these as `generic` (or `none`) and skips them entirely. For an LLM agent, these are invisible — it literally cannot click them.

**Solution**: Three-source merge. Cross-reference the AX tree with `DOM.getDocument` (to find `onclick`, `tabindex`, `jsaction` attributes) and `DOMSnapshot.captureSnapshot` (to find `cursor:pointer` in computed styles). Promote detected clickable generics to `role: 'clickable'` and assign them refs.

### 2. No spatial awareness

The a11y tree has zero position data. Every element is treated as equally present, but on a long page most content is offscreen. Sending 2000 elements to an LLM when only 200 are visible wastes tokens and confuses navigation.

**Solution**: `DOMSnapshot.captureSnapshot` with `includeDOMRects: true` gives bounding boxes for every laid-out element. Combined with `page.evaluate()` for viewport dimensions and scroll position, you can filter to visible elements only (`viewport` mode) or include everything (`full` mode).

### 3. Missing heading levels

CDP reports headings as `role: 'heading'` but doesn't include the level (h1-h6) in the node's primary data. It's buried in the `properties` array as `{ name: 'level', value: { value: 2 } }`. Without levels, an LLM can't understand document hierarchy.

### 4. Missing placeholders and input types

Form fields have placeholder text and input types (`email`, `password`, `search`, `tel`) that are critical context for filling forms. CDP puts these in different places — sometimes in AX properties, sometimes only in DOM attributes.

### 5. No size control

Real pages produce 20-100KB of a11y tree text. Most LLM context windows can handle this, but it's wasteful. You need progressive trimming that preserves interactive elements while cutting decorative content.

## The Three-Source Merge Architecture

```
CDP Session (3 parallel calls, ~150-350ms total)
├── Accessibility.getFullAXTree   → semantic roles, names, states, hierarchy
├── DOM.getDocument({depth:-1})   → tag names, attributes, event handlers
└── DOMSnapshot.captureSnapshot   → bounding boxes, computed styles, visibility
        ↓
    merge by backendNodeId
        ↓
    EnrichedNode tree (all sources combined)
        ↓
    11-step pipeline: prune → flatten → filter → render → trim
        ↓
    { snapshot, refMap, meta }
```

The key insight is that `backendNodeId` is the universal join key across all three CDP domains. Every AX node, DOM node, and DOMSnapshot entry references the same `backendNodeId`, enabling O(1) lookups during enrichment.

### Performance

The three parallel CDP calls add ~100-200ms over a single `getFullAXTree` call. This is acceptable because the output quality improvement is dramatic — clickable elements that were invisible now have refs, viewport filtering cuts token usage by 40-70%, and the LLM gets spatial context it couldn't have before.

## The 11-Step Pipeline

The pipeline order matters — each step assumes the output shape of previous steps.

1. **buildAxTree** — Parse AX nodes into an EnrichedNode tree. Includes ALL nodes (even generic/none). This is a deliberate departure from the old approach which filtered during tree-building. You can't know if a `generic` node is clickable until Step 2.

2. **enrichFromDOM** — Match nodes by `backendNodeId` to DOM tree. Add tag names, attributes (placeholder, type, href, src, data-testid), and detect clickability. Promote clickable generics: `div` → `clickable`, `tr` → `row`, `li` → `listitem`, `a` → `link`.

3. **enrichFromSnapshot** — Match nodes to DOMSnapshot bounds. Set `isVisible` (non-zero dimensions), `isInViewport` (intersects viewport rectangle). Nodes without bounds are kept (safe default).

4. **pruneEmpty** — Bottom-up removal of containers with no role, no name, no children. SKIP_ROLES (`InlineTextBox`, `LayoutTable*`) are always removed. Single-child containers pass their child up.

5. **flattenChains** — Collapse `generic > generic > link` chains. When a flattening role (`generic`, `none`, `group`, `presentation`) has a single child and no name, replace it with the child in the parent's children array.

6. **removeRedundantText** — Remove `StaticText` children whose name exactly matches the parent's name. Common pattern: `link "Home" > StaticText "Home"` — the text adds nothing.

7. **filterViewport** — (viewport mode only) Remove subtrees entirely offscreen, with 200px margin. Always keep landmarks (`navigation`, `main`, `banner`, etc.) and headings for structural context, even if offscreen.

8. **collapseRepeatingLists** — When a parent has >10 children with the same role, keep first 10 and add `... (N more)`. Prevents search results and product listings from dominating the output.

9. **assignRefs** — Late assignment (after all pruning) gives sequential, dense ref numbers (`e1`, `e2`, ...). Only interactive/clickable nodes get refs.

10. **renderSnapshot** — YAML-like indented text format. Live regions (`alert`, `status`) are hoisted to the top with `!` prefix. Three modes: `viewport` (hierarchical, filtered), `full` (hierarchical, all), `interactive` (flat list of refs + headings).

11. **trimToSize** — Progressive cascade when output exceeds `maxChars`: remove `- text:` lines → shorten URLs to paths → remove depth > 4 → remove non-interactive landmarks → hard truncate with count.

## Output Format Design

```
- role "name" [eN] → /relative/url value="x" placeholder="..." (state1, state2)
- role "name":           ← colon = has children
  - child ...
- text: inline content   ← text nodes
! [alert] message        ← live regions at top
```

### Key decisions

**YAML-like over bracket format**: The old format `[role ref] "name"` worked but was noisy. The new `- role "name" [ref]` format reads more naturally in LLM context and is consistent with how Playwright's MCP tools format a11y trees.

**Relative URLs for same-origin**: `→ /products/macbook` instead of `→ https://example.com/products/macbook`. Saves tokens and reduces noise. Cross-origin URLs stay full.

**Colon for containers**: `- navigation "Main Menu":` signals that children follow. Gives the LLM clear structural cues without extra tokens.

**Live regions at top**: Alerts and status messages are time-sensitive. Hoisting them above the tree ensures the LLM sees them first, regardless of where they appear in the DOM.

## Clickability Detection Heuristics

The `detectClickability` function checks (in order):

1. **AX role** — Already in `INTERACTIVE_ROLES` set
2. **Event handler attributes** — `onclick`, `onmousedown`, `onmouseup`, `ontouchstart`, `jsaction` (Google's event delegation)
3. **tabindex** — Any value except `-1` (negative tabindex means focusable but not tab-reachable — still interactive)
4. **ARIA role attribute** — DOM `role` attribute matching interactive roles (catches cases where AX tree reports `generic` but DOM has `role="button"`)
5. **contenteditable** — Any value except `false`
6. **cursor:pointer** — From `DOMSnapshot.captureSnapshot` computed styles, when `pointer-events` is not `none`

The `cursor:pointer` check is the most interesting — it catches the React/Vue/Angular pattern where click handlers are attached via JS frameworks (no `onclick` attribute) but the element is styled as clickable. It has false positives (hover effects on non-interactive containers) but in practice the signal is strong enough.

## DOMSnapshot Parsing

`DOMSnapshot.captureSnapshot` returns a parallel-array structure (not a tree), which is unintuitive to parse:

```
documents[0].nodes.backendNodeId = [101, 102, 103, ...]  // all nodes
documents[0].layout.nodeIndex    = [0, 2, 5, ...]        // indices into nodes array
documents[0].layout.bounds       = [[x,y,w,h], ...]      // parallel to nodeIndex
documents[0].layout.styles       = [[idx,idx,...], ...]   // parallel to nodeIndex, indices into strings[]
```

Only laid-out nodes appear in `layout` — hidden elements are absent. The `nodeIndex` maps layout entries back to the `nodes` array, where you find the `backendNodeId` for cross-referencing.

Computed styles use a string table (`snapshot.strings[]`). Each style entry is an array of indices into this table, one per requested property (in the order you specified in `computedStyles`). So if you requested `['display', 'visibility', 'opacity', 'cursor', 'pointer-events']`, then `styles[i][3]` is the string table index for the `cursor` value.

## Modes

- **viewport** (default): Filters to visible elements + 200px margin. Adds scroll hints at footer. Best for agents navigating a page step-by-step.
- **full**: Complete tree, no viewport filtering. Still subject to `maxChars` trimming. Best for understanding page structure.
- **interactive**: Flat list of only ref'd elements + headings. No hierarchy, minimal tokens (~120 tokens for 10 elements). Best for quick "what can I click?" queries.

## Size Reduction Results (observed)

| Site | Full tree | Viewport mode | Reduction |
|------|-----------|---------------|-----------|
| Hacker News | ~15KB | ~8KB | ~47% |
| GitHub org page | ~22KB | ~12KB | ~45% |
| maxChars=3000 | varies | ~3KB | trimmed |

The progressive trimming cascade is important — removing `- text:` lines first preserves all interactive elements while cutting context text. Hard truncation is a last resort.

## What This Doesn't Do (Future Work)

- **Ref-to-Selector mapping**: Converting `[e13]` to a durable Playwright locator like `getByRole('button', {name: 'Submit'})`. Currently refs are session-ephemeral.
- **Content Selectors / ScraperBlueprint**: Auto-detecting link containers and content containers for index→detail scraping patterns.
- **iframe stitching**: Cross-frame a11y tree merging. Each frame gets its own `RootWebArea`.
- **Shadow DOM traversal**: `DOM.getDocument({pierce: true})` handles shadow roots for DOM enrichment, but the AX tree may not fully represent shadow content.
- **DOM mutation observation**: The snapshot is a point-in-time capture. For SPAs with dynamic content, you'd need to re-snapshot after interactions.
