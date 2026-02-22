# LLM-Optimized A11y Tree — Implementation Plan

---

## Files to Create

| File | Purpose |
|------|---------|
| `services/snapshotBuilder.ts` | Core enriched tree builder: CDP calls, merge, prune, render |

Single new file. All logic in one module (builder + pruner + renderer).
The module exports `getEnrichedSnapshot()` with the new signature.

## Files to Modify

| File | Change |
|------|--------|
| `services/contentExtractor.ts` | Replace `getEnrichedSnapshot()` import with new module; remove old implementation (lines 240-455) |
| `services/types.ts` | Update `EnrichedSnapshotResult` with `meta` field, add `SnapshotOptions` |
| `routes/content.ts` | Pass new `mode` and `maxChars` query params to `getEnrichedSnapshot()` |

---

## Implementation Order

### Phase 1: Core Builder (~400 lines)

**`services/snapshotBuilder.ts`**

```typescript
// --- Public API ---

export async function getEnrichedSnapshot(
  page: PageLike,
  options?: SnapshotOptions,
): Promise<EnrichedSnapshotResult>

// --- Internal pipeline ---

// 1. CDP data fetching (parallel)
async function fetchCDPData(cdp: CDPSession): Promise<{
  axNodes: AXNode[];
  domRoot: Protocol.DOM.Node;
  snapshot: Protocol.DOMSnapshot.CaptureSnapshotResult;
}>

// 2. Tree construction
function buildAxTree(axNodes: AXNode[]): EnrichedNode[]
function enrichFromDOM(nodes: EnrichedNode[], domRoot: Protocol.DOM.Node, snapshot: SnapshotResult): void
function enrichFromSnapshot(nodes: EnrichedNode[], snapshot: SnapshotResult, viewport: Rect, scroll: Point): void

// 3. Pruning pipeline
function pruneEmpty(node: EnrichedNode): boolean
function flattenChains(node: EnrichedNode): EnrichedNode
function removeRedundantText(node: EnrichedNode): void
function filterViewport(roots: EnrichedNode[], viewport: Rect, scroll: Point): EnrichedNode[]
function collapseRepeatingLists(node: EnrichedNode): void

// 4. Ref assignment
function assignRefs(roots: EnrichedNode[]): Map<string, RefEntry>

// 5. Rendering
function renderSnapshot(roots: EnrichedNode[], meta: SnapshotMeta): string
function trimToSize(output: string, maxChars: number): { text: string; truncated: boolean }

// 6. Clickability detection
function detectClickability(node: EnrichedNode, domNode: DOMNode, styles: StyleMap): boolean
```

### Phase 2: Type Updates

**`services/types.ts`** — Add/update:

```typescript
export interface SnapshotOptions {
  rootSelector?: string;
  mode?: 'viewport' | 'full' | 'interactive';
  maxChars?: number;
}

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
    snapshotVersion: number;
    url: string;
    title: string;
    viewport: { width: number; height: number };
    scroll: { x: number; y: number };
    totalElements: number;
    renderedElements: number;
    truncated: boolean;
    mode: 'viewport' | 'full' | 'interactive';
  };
}
```

### Phase 3: Integration

**`services/contentExtractor.ts`** — Replace import:

```typescript
// Before
export async function getEnrichedSnapshot(page, opts) { ... }

// After
// Remove the 200-line getEnrichedSnapshot function (lines 240-455)
// Re-export from snapshotBuilder:
export { getEnrichedSnapshot } from './snapshotBuilder.js';
```

All existing callers (`routes/content.ts`, `getContent()` in contentExtractor)
continue to work with the same function signature. The new `options` fields
are optional with backward-compatible defaults.

**`routes/content.ts`** — Pass new params:

```typescript
if (format === 'atree') {
  let rootSelector: string | undefined;
  if (scope !== 'article' && scope !== 'full') {
    rootSelector = scope;
  } else if (scope === 'article') {
    rootSelector = 'main, article, [role="main"]';
  }

  const mode = (ctx.url.searchParams.get('mode') || 'viewport') as SnapshotOptions['mode'];
  const maxCharsParam = ctx.url.searchParams.get('maxChars');
  const maxChars = maxCharsParam ? parseInt(maxCharsParam, 10) : undefined;

  const { snapshot, meta } = await getEnrichedSnapshot(page, {
    rootSelector,
    mode,
    maxChars,
  });

  const pageUrl = page.url();
  const title = await page.title();
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(`# ${title}\n# ${pageUrl}\n# viewport: ${meta.viewport.width}x${meta.viewport.height} | scroll: ${meta.scroll.x},${meta.scroll.y} | snapshot: v${meta.snapshotVersion} | mode: ${meta.mode}\n\n${snapshot}`);
  return;
}
```

---

## Key Implementation Details

### Parallel CDP Calls

```typescript
async function fetchCDPData(cdp: CDPSession) {
  const [axResult, domResult, snapshotResult] = await Promise.all([
    cdp.send('Accessibility.getFullAXTree'),
    cdp.send('DOM.getDocument', { depth: -1, pierce: true }),
    cdp.send('DOMSnapshot.captureSnapshot', {
      computedStyles: ['display', 'visibility', 'opacity', 'cursor', 'pointer-events'],
      includeDOMRects: true,
      includePaintOrder: false,  // Skip for now, add if needed for occlusion
    }),
  ]);

  return {
    axNodes: axResult.nodes,
    domRoot: domResult.root,
    snapshot: snapshotResult,
  };
}
```

### Building the DOM Lookup Table

The DOM document is a nested tree. We flatten it into a `Map<backendNodeId, DOMNode>`
for O(1) lookup during enrichment:

```typescript
function buildDOMLookup(root: Protocol.DOM.Node): Map<number, Protocol.DOM.Node> {
  const map = new Map<number, Protocol.DOM.Node>();

  function walk(node: Protocol.DOM.Node) {
    if (node.backendNodeId) {
      map.set(node.backendNodeId, node);
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
    // Shadow DOM
    if (node.shadowRoots) {
      for (const shadow of node.shadowRoots) walk(shadow);
    }
    // Content document (iframes)
    if (node.contentDocument) walk(node.contentDocument);
  }

  walk(root);
  return map;
}
```

### DOMSnapshot Bounding Box Matching

DOMSnapshot returns parallel arrays. The `backendNodeId` array aligns with
the `bounds` array from the layout section:

```typescript
function buildBoundsLookup(
  snapshot: Protocol.DOMSnapshot.CaptureSnapshotResult,
): Map<number, { x: number; y: number; width: number; height: number }> {
  const map = new Map();

  for (const doc of snapshot.documents) {
    const nodeIds = doc.nodes.backendNodeId || [];
    const layoutNodeIndex = doc.layout?.nodeIndex || [];
    const bounds = doc.layout?.bounds || [];

    // layout arrays are indexed differently from nodes
    // layoutNodeIndex[i] = index into nodes array
    // bounds[i] = [x, y, width, height] for that layout entry
    for (let i = 0; i < layoutNodeIndex.length; i++) {
      const nodeIndex = layoutNodeIndex[i];
      const nodeId = nodeIds[nodeIndex];
      if (nodeId !== undefined && bounds[i]) {
        const [x, y, w, h] = bounds[i];
        map.set(nodeId, { x, y, width: w, height: h });
      }
    }
  }

  return map;
}
```

### Computed Style Matching for Clickability

```typescript
function buildStyleLookup(
  snapshot: Protocol.DOMSnapshot.CaptureSnapshotResult,
): Map<number, { cursor: string; pointerEvents: string }> {
  const map = new Map();
  const strings = snapshot.strings;

  for (const doc of snapshot.documents) {
    const nodeIds = doc.nodes.backendNodeId || [];
    const computedStyles = doc.layout?.styles || [];
    const layoutNodeIndex = doc.layout?.nodeIndex || [];

    for (let i = 0; i < layoutNodeIndex.length; i++) {
      const nodeIndex = layoutNodeIndex[i];
      const nodeId = nodeIds[nodeIndex];
      const styleIndices = computedStyles[i];
      if (nodeId === undefined || !styleIndices) continue;

      // computedStyles requested: ['display', 'visibility', 'opacity', 'cursor', 'pointer-events']
      // styleIndices is array of string table indices, one per requested property
      map.set(nodeId, {
        cursor: strings[styleIndices[3]] || '',
        pointerEvents: strings[styleIndices[4]] || '',
      });
    }
  }

  return map;
}
```

### Snapshot Versioning

A module-level counter increments per snapshot call. This enables stale ref detection:

```typescript
let snapshotVersionCounter = 0;

export async function getEnrichedSnapshot(page, options) {
  const version = ++snapshotVersionCounter;
  // ...
  return {
    snapshot: renderedText,
    refMap,
    meta: { snapshotVersion: version, ... },
  };
}
```

When an agent tool receives a ref action, it compares the ref's snapshot version
to the current version:

```typescript
function resolveRef(ref: string, expectedVersion: number): Element | null {
  if (expectedVersion !== currentSnapshotVersion) {
    throw new Error(`Stale ref ${ref} from snapshot v${expectedVersion}. Current is v${currentSnapshotVersion}. Take a new snapshot.`);
  }
  return refMap.get(ref);
}
```

### Getting Viewport and Scroll Position

```typescript
async function getViewportInfo(page: PageLike): Promise<{
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
}> {
  const result = await (page as any).evaluate(() => ({
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
    },
    scroll: {
      x: window.scrollX,
      y: window.scrollY,
    },
  }));
  return result;
}
```

---

## Migration Strategy

### Backward Compatibility

1. **Same export name**: `getEnrichedSnapshot` — all callers work without changes
2. **Same return type**: `{ snapshot: string, refMap: Map }` — the `meta` field is additive
3. **Same default behavior**: Without new params, output is similar (viewport mode shows slightly less than full, but more relevant)
4. **Same API endpoint**: `/get/content?format=atree` — new params are optional

### Output Format Change

The output format changes from `[role ref] "name"` to `- role "name" [ref]`.
This is a **breaking change for parsers** that consume the text output, but:

- The primary consumer is LLMs, which adapt to format changes naturally
- The scraper agent plans haven't been implemented yet (so no migration needed)
- Human readers benefit from the more readable format

If backward compatibility is critical, add a `&v=1` parameter to get the old format.

---

## Testing Strategy

### Unit Tests (if test framework available)

```
snapshotBuilder.test.ts:
  - buildAxTree: correct tree structure from sample AX nodes
  - enrichFromDOM: clickability detection for div[onclick], cursor:pointer
  - pruneEmpty: removes empty containers, keeps named ones
  - flattenChains: collapses generic > generic > button to button
  - removeRedundantText: removes duplicate text, keeps unique text
  - collapseRepeatingLists: truncates lists at 10 items
  - renderSnapshot: correct output format for various node types
  - trimToSize: progressive trimming stays under budget
```

### Manual Testing

```bash
# Basic test — compare old vs new output
curl "http://localhost:9941/get/content?format=atree&scope=full&url=https://news.ycombinator.com&apiKey=KEY"

# Viewport mode
curl "http://localhost:9941/get/content?format=atree&mode=viewport&url=https://amazon.com&apiKey=KEY"

# Interactive mode
curl "http://localhost:9941/get/content?format=atree&mode=interactive&url=https://github.com&apiKey=KEY"

# Size control
curl "http://localhost:9941/get/content?format=atree&maxChars=5000&url=https://amazon.com&apiKey=KEY"

# Scoped
curl "http://localhost:9941/get/content?format=atree&scope=main&url=https://example.com&apiKey=KEY"
```

### Validation Checklist

For each test page, verify:

- [ ] Interactive elements all have refs
- [ ] `<div onclick>` elements detected as clickable
- [ ] Elements with `cursor: pointer` detected as clickable
- [ ] Heading levels present (`[level=N]`)
- [ ] Placeholder text present for text inputs
- [ ] Same-origin URLs show relative paths
- [ ] Long lists collapsed at 10 items
- [ ] Output under 50,000 chars for complex pages
- [ ] Viewport mode excludes offscreen elements
- [ ] Interactive mode is flat and compact
- [ ] Scroll hints present in viewport mode
- [ ] Live regions (alerts) appear at top of output
- [ ] Empty containers not in output
- [ ] Single-child chains flattened
- [ ] Redundant text (matching parent name) removed
- [ ] refMap contains only elements visible in output
