# LLM-Optimized A11y Tree — Architecture

---

## Data Pipeline

### Current Flow (Single Source)

```
CDP Session
    │
    ▼
Accessibility.getFullAXTree
    │
    ▼
Filter by role (KEEP_ROLES / SKIP_ROLES)
    │
    ▼
Render indented text + refs
    │
    ▼
Return { snapshot: string, refMap: Map }
```

### New Flow (Three-Source Merge)

```
CDP Session (reused)
    │
    ├──> Accessibility.getFullAXTree        ──┐
    │                                         │
    ├──> DOM.getDocument({ depth: -1 })     ──┼──> buildEnrichedTree()
    │                                         │
    └──> DOMSnapshot.captureSnapshot({      ──┘
           computedStyles: [],                     │
           includeDOMRects: true               │
         })                                    │
                                               ▼
                                        Enriched Node Tree
                                               │
                                    ┌──────────┼──────────┐
                                    │          │          │
                                    ▼          ▼          ▼
                              pruneTree()  filterViewport()  flattenChains()
                                    │          │          │
                                    └──────────┼──────────┘
                                               │
                                               ▼
                                        renderSnapshot()
                                               │
                                               ▼
                                  { snapshot, refMap, meta }
```

### Parallel CDP Calls

All three CDP calls are independent and execute in parallel:

```typescript
const [axResult, domResult, snapshotResult] = await Promise.all([
  cdp.send('Accessibility.getFullAXTree'),
  cdp.send('DOM.getDocument', { depth: -1, pierce: true }),
  cdp.send('DOMSnapshot.captureSnapshot', {
    computedStyles: ['display', 'visibility', 'opacity', 'cursor', 'pointer-events'],
    includeDOMRects: true,
    includePaintOrder: true,
  }),
]);
```

**Performance budget**: Native `getFullAXTree` alone takes ~50-150ms. Adding DOM + snapshot
adds ~100-200ms. Total: ~150-350ms — acceptable for a non-real-time API call.

---

## Enriched Node Structure

### Internal Representation

```typescript
interface EnrichedNode {
  // From a11y tree
  axNodeId: string;
  role: string;                    // ARIA role (button, link, heading, etc.)
  name: string;                    // Computed accessible name
  value: string;                   // Current value (inputs, selects)
  description: string;             // Accessible description
  level?: number;                  // Heading level (1-6)
  states: Set<string>;             // checked, disabled, expanded, pressed, required, focused

  // From DOM
  tagName: string;                 // Original HTML tag
  backendNodeId: number;           // CDP backend node ID
  attributes: {                    // Selected attributes
    placeholder?: string;
    type?: string;                 // input type
    href?: string;
    src?: string;
    'data-testid'?: string;
  };
  isClickable: boolean;            // Has click handler or cursor:pointer
  isEditable: boolean;             // contenteditable or input/textarea

  // From DOMSnapshot
  bounds?: {                       // Bounding box in page coordinates
    x: number;
    y: number;
    width: number;
    height: number;
  };
  isVisible: boolean;              // Computed from display/visibility/opacity
  isInViewport: boolean;           // Intersects current viewport
  paintOrder: number;              // For occlusion detection

  // Tree structure
  children: EnrichedNode[];
  parent: EnrichedNode | null;

  // Output
  ref?: string;                    // e1, e2, ... (interactive elements only)
}
```

---

## Merge Algorithm

### Step 1: Build A11y Tree (Primary Structure)

Parse `Accessibility.getFullAXTree` into a tree of `EnrichedNode` objects.
This establishes the semantic structure — roles, names, states.

```typescript
function buildAxTree(nodes: AXNode[]): Map<string, EnrichedNode> {
  const nodeMap = new Map<string, EnrichedNode>();

  for (const node of nodes) {
    if (node.ignored) continue;

    const role = node.role?.value;
    if (!role || SKIP_ROLES.has(role)) continue;

    nodeMap.set(node.nodeId, {
      axNodeId: node.nodeId,
      role,
      name: node.name?.value || '',
      value: node.value?.value || '',
      description: node.description?.value || '',
      level: extractLevel(node),
      states: extractStates(node),
      tagName: '',           // filled in step 2
      backendNodeId: node.backendDOMNodeId || 0,
      attributes: {},        // filled in step 2
      isClickable: false,    // filled in step 2
      isEditable: false,
      bounds: undefined,     // filled in step 3
      isVisible: true,
      isInViewport: true,
      paintOrder: 0,
      children: [],
      parent: null,
    });
  }

  // Wire parent-child relationships from AX childIds
  for (const node of nodes) {
    const enriched = nodeMap.get(node.nodeId);
    if (!enriched || !node.childIds) continue;
    for (const childId of node.childIds) {
      const child = nodeMap.get(childId);
      if (child) {
        enriched.children.push(child);
        child.parent = enriched;
      }
    }
  }

  return nodeMap;
}
```

### Step 2: Enrich from DOM

Match a11y nodes to DOM nodes via `backendNodeId`. Add tag names,
attributes, and clickability detection.

```typescript
function enrichFromDOM(
  axNodes: Map<string, EnrichedNode>,
  domDocument: Protocol.DOM.Node,
  snapshotStyles: ComputedStyleData,
): void {
  // Build backendNodeId → DOM node lookup from flattened DOM
  const domLookup = buildDOMLookup(domDocument);

  for (const [, enriched] of axNodes) {
    const domNode = domLookup.get(enriched.backendNodeId);
    if (!domNode) continue;

    enriched.tagName = (domNode.nodeName || '').toLowerCase();

    // Extract useful attributes
    const attrs = parseAttributes(domNode.attributes || []);
    enriched.attributes = {
      placeholder: attrs.placeholder,
      type: attrs.type,
      href: attrs.href,
      src: attrs.src,
      'data-testid': attrs['data-testid'],
    };

    // Clickability detection (see 02-enrichment.md)
    enriched.isClickable = detectClickability(enriched, domNode, snapshotStyles);
    enriched.isEditable = detectEditability(enriched, domNode);
  }
}
```

### Step 3: Add Spatial Data from DOMSnapshot

Match nodes to bounding boxes via `backendNodeId` index alignment.

```typescript
function enrichFromSnapshot(
  axNodes: Map<string, EnrichedNode>,
  snapshot: Protocol.DOMSnapshot.CaptureSnapshotResult,
  viewportSize: { width: number; height: number },
  scrollPosition: { x: number; y: number },
): void {
  // DOMSnapshot returns parallel arrays indexed by document order
  // backendNodeId at index i corresponds to bounds at index i
  const { documents } = snapshot;

  for (const doc of documents) {
    const nodeIds = doc.nodes.backendNodeId || [];
    const bounds = doc.layout?.bounds || [];

    for (let i = 0; i < nodeIds.length; i++) {
      const nodeId = nodeIds[i];
      // Find enriched node with this backendNodeId
      const enriched = findByBackendNodeId(axNodes, nodeId);
      if (!enriched || !bounds[i]) continue;

      const [x, y, width, height] = bounds[i];
      enriched.bounds = { x, y, width, height };

      // Viewport intersection
      enriched.isInViewport = rectsIntersect(
        { x, y, width, height },
        {
          x: scrollPosition.x,
          y: scrollPosition.y,
          width: viewportSize.width,
          height: viewportSize.height,
        },
      );
    }
  }
}
```

---

## Output Generation

After merging, the enriched tree goes through three post-processing steps
before rendering (detailed in [04-viewport-and-pruning.md](./04-viewport-and-pruning.md)):

1. **`pruneTree()`** — Remove empty containers, collapsed generic wrappers
2. **`filterViewport()`** — In viewport mode, remove offscreen subtrees
3. **`flattenChains()`** — Collapse `generic > generic > link` into just `link`

Then `renderSnapshot()` produces the final text output
(format detailed in [03-output-format.md](./03-output-format.md)).

---

## API Surface (Unchanged)

The enriched tree is exposed through the same endpoints:

```
GET /get/content?format=atree&scope=article&url=...&session=...
GET /get/content?format=atree&scope=full
GET /get/content?format=atree&scope=.my-selector
```

New query parameters (additive, backward compatible):

| Parameter | Default | Description |
|-----------|---------|-------------|
| `mode` | `viewport` | `viewport` (visible area), `full` (entire page), `interactive` (only actionable elements) |
| `maxChars` | `50000` | Maximum output character count (intelligent trim) |

The `getEnrichedSnapshot()` function signature gains optional parameters:

```typescript
interface SnapshotOptions {
  rootSelector?: string;       // Existing: CSS selector to scope root
  mode?: 'viewport' | 'full' | 'interactive';  // New
  maxChars?: number;           // New
}

export async function getEnrichedSnapshot(
  page: PageLike,
  options?: SnapshotOptions,
): Promise<EnrichedSnapshotResult>
```

The `EnrichedSnapshotResult` type gains metadata:

```typescript
export interface EnrichedSnapshotResult {
  snapshot: string;
  refMap: Map<string, {
    role: string;
    name: string;
    value: string;
    nodeId: string;
    backendDOMNodeId: number;
    bounds?: { x: number; y: number; width: number; height: number };
  }>;
  meta: {
    snapshotVersion: number;     // For stale ref detection
    url: string;
    title: string;
    viewport: { width: number; height: number };
    scroll: { x: number; y: number };
    totalElements: number;       // Before pruning
    renderedElements: number;    // After pruning
    truncated: boolean;          // Hit maxChars limit
    mode: 'viewport' | 'full' | 'interactive';
  };
}
```

---

## Performance Expectations

| Metric | Current | After |
|--------|---------|-------|
| CDP calls | 1 | 3 (parallel) |
| Total latency | 50-150ms | 150-350ms |
| Output size (typical page) | 2-10KB | 2-8KB (viewport mode, more focused) |
| Output size (complex page) | 10-100KB+ (unbounded) | Max 50KB (enforced) |
| Token count (typical) | 1-5K tokens | 1-4K tokens (viewport + pruning) |
| Interactive coverage | ~85% (misses div[onclick]) | ~95% (clickability detection) |
