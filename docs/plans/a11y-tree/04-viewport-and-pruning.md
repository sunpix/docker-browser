# LLM-Optimized A11y Tree — Viewport Filtering & Pruning

> Reducing noise and size while preserving everything the LLM needs
> to understand the page and take action.

---

## 1. Viewport Filtering

### Why Viewport Matters

A full Amazon product page can have 10,000+ accessibility nodes. Most are
offscreen (footer, related products below the fold, hidden menus). Sending
all of them wastes tokens and dilutes the LLM's attention.

**Default behavior**: Only include elements whose bounding box intersects
the current viewport (plus a 200px margin for elements about to scroll into view).

### Implementation

```typescript
function filterViewport(
  root: EnrichedNode,
  viewport: { width: number; height: number },
  scroll: { x: number; y: number },
  margin: number = 200,
): EnrichedNode {
  const viewRect = {
    x: scroll.x - margin,
    y: scroll.y - margin,
    width: viewport.width + margin * 2,
    height: viewport.height + margin * 2,
  };

  return filterTree(root, (node) => {
    // Always keep landmarks (navigation, main, banner, contentinfo)
    // even if partially offscreen — they provide orientation
    if (LANDMARK_ROLES.has(node.role)) return true;

    // Always keep headings — they provide page structure context
    if (node.role === 'heading') return true;

    // Keep if in viewport or no bounds info available
    if (!node.bounds) return true;
    return rectsIntersect(node.bounds, viewRect);
  });
}

const LANDMARK_ROLES = new Set([
  'navigation', 'main', 'banner', 'contentinfo',
  'form', 'search', 'region', 'complementary',
]);
```

### Viewport Info in Output

The output header includes scroll position so the LLM can reason about
what's visible and request scrolling:

```
# viewport: 1920x1080 | scroll: 0,2400 | snapshot: v3 | showing: middle of page
```

The footer includes a scroll hint:

```
--- scrollable: 800px above, 1200px below ---
```

This tells the LLM there's more content above and below, and roughly
how much scrolling is available.

---

## 2. Tree Pruning

### 2.1 Empty Container Removal

Containers with no meaningful children are removed:

```
Before:
  - region "Sidebar":
    - generic:
      - generic:

After:
  (removed entirely)
```

```typescript
function pruneEmpty(node: EnrichedNode): boolean {
  // Recursively prune children first
  node.children = node.children.filter(child => pruneEmpty(child));

  // Keep if: has ref, has name, has children, is text content
  if (node.ref) return true;
  if (node.name && node.name.length > 0) return true;
  if (node.children.length > 0) return true;
  if (node.role === 'StaticText') return true;

  return false;
}
```

### 2.2 Single-Child Chain Flattening

Chains of wrapper containers that add no semantic value are collapsed:

```
Before:
  - generic:
    - generic:
      - generic:
        - link "Products" [e1] → /products

After:
  - link "Products" [e1] → /products
```

The rule: if a node has exactly one child, has no name, has no ref,
and has a generic/none role, replace it with its child (preserving depth).

```typescript
function flattenChains(node: EnrichedNode): EnrichedNode {
  // Recursively flatten children first
  node.children = node.children.map(flattenChains);

  // Flatten condition: single child, no name, no ref, generic role
  while (
    node.children.length === 1 &&
    !node.name &&
    !node.ref &&
    FLATTENING_ROLES.has(node.role)
  ) {
    const child = node.children[0];
    // Absorb the child, keeping child's attributes
    node = { ...child, parent: node.parent };
  }

  return node;
}

const FLATTENING_ROLES = new Set([
  'generic', 'none', 'group', 'presentation',
]);
```

### 2.3 List Item Deduplication

Many sites have long lists where each item follows the same pattern.
After 5-10 items, the LLM understands the pattern. We can collapse:

```
Before (20 items):
  - list "Search Results":
    - listitem:
      - link "Result 1" [e1] → /r/1
      - text: Description of result 1
    - listitem:
      - link "Result 2" [e2] → /r/2
      - text: Description of result 2
    ... (18 more similar items)

After (first 10 + count):
  - list "Search Results":
    - listitem:
      - link "Result 1" [e1] → /r/1
      - text: Description of result 1
    ... (9 more similar items shown)
    --- 10 more items below (scroll to see) ---
```

Rule: For lists with >10 items of the same structure, show the first 10
and collapse the rest with a count indicator. The collapsed items still
get ref IDs (they're in the refMap), but don't appear in the text output.

```typescript
const MAX_LIST_ITEMS = 10;

function collapseRepeatingLists(node: EnrichedNode): void {
  if ((node.role === 'list' || node.role === 'grid') && node.children.length > MAX_LIST_ITEMS) {
    const total = node.children.length;
    const collapsed = total - MAX_LIST_ITEMS;
    node.children = node.children.slice(0, MAX_LIST_ITEMS);
    node.collapsedCount = collapsed;  // Rendered as "--- N more items ---"
  }

  // Recurse
  for (const child of node.children) {
    collapseRepeatingLists(child);
  }
}
```

### 2.4 Redundant Text Removal

When a text node's content is identical to its parent's name, remove it:

```
Before:
  - button "Add to Cart" [e5]
    - text: Add to Cart

After:
  - button "Add to Cart" [e5]
```

```typescript
function removeRedundantText(node: EnrichedNode): void {
  node.children = node.children.filter(child => {
    if (child.role !== 'StaticText') return true;
    // Remove if text matches parent name exactly
    if (child.name === node.name) return false;
    return true;
  });

  for (const child of node.children) {
    removeRedundantText(child);
  }
}
```

### 2.5 Image Noise Reduction

Decorative images and icon images without alt text are removed unless
they're the only child of an interactive element:

```typescript
function shouldKeepImage(node: EnrichedNode): boolean {
  if (node.role !== 'image' && node.role !== 'img') return true;

  // Keep if has meaningful alt text
  if (node.name && node.name.length > 2 && node.name !== 'icon') return true;

  // Keep if inside a clickable element (might be a button icon)
  if (node.parent?.isClickable || node.parent?.ref) return true;

  return false;
}
```

---

## 3. Processing Pipeline Order

The order matters. Each step assumes the output of previous steps.

```
1. buildAxTree()          Build base tree from a11y nodes
        │
2. enrichFromDOM()        Add tag names, attributes, clickability
        │
3. enrichFromSnapshot()   Add bounds, visibility, viewport intersection
        │
4. pruneEmpty()           Remove containers with no content
        │
5. flattenChains()        Collapse single-child wrapper chains
        │
6. removeRedundantText()  Remove text duplicating parent name
        │
7. filterViewport()       Remove offscreen elements (if mode=viewport)
        │
8. collapseRepeatingLists()  Truncate long lists to 10 items
        │
9. assignRefs()           Assign e1, e2, ... to interactive elements
        │
10. renderSnapshot()      Serialize to text format
        │
11. trimToSize()          Enforce maxChars limit if needed
```

### Why Refs Are Assigned Late (Step 9)

Refs are assigned after all pruning/filtering so that:
- Ref numbers are sequential and dense (no gaps from pruned elements)
- The refMap only contains elements that are actually in the output
- Ref count is predictable (matches what the LLM sees)

---

## 4. Occlusion Detection (Optional, Future)

Browser-Use detects elements that are visually occluded by other elements
(modals, overlays, sticky headers) using paint order from DOMSnapshot.

This is a nice-to-have but adds complexity. For now, we rely on:
- Viewport filtering (most occlusion is by offscreen elements)
- `aria-hidden="true"` (already handled by native a11y tree)
- Modal/dialog detection (dialogs appear in the a11y tree with `role=dialog`)

If needed later, the `paintOrder` field from DOMSnapshot can identify
elements that are painted over by others at the same position.

---

## 5. Expected Size Reductions

| Optimization | Typical Reduction |
|-------------|-------------------|
| Native a11y tree vs raw DOM | 10-100x smaller |
| Role-based pruning (SKIP_ROLES) | 30-50% of remaining |
| Empty container removal | 10-20% |
| Single-child flattening | 5-15% |
| Viewport filtering | 40-70% (page-dependent) |
| Redundant text removal | 5-10% |
| List collapse (>10 items) | Varies; up to 50% for search results |
| **Combined** | **Typical page: 2-8KB output** |

Compare to current `getEnrichedSnapshot()` which produces 2-100KB+ with
no size control.
