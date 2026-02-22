/**
 * Snapshot Builder — LLM-Optimized Accessibility Tree
 *
 * Three-source merge pipeline:
 *   1. Accessibility.getFullAXTree  → roles, names, states, semantics
 *   2. DOM.getDocument({depth:-1})  → tag names, attributes, clickability
 *   3. DOMSnapshot.captureSnapshot  → bounding boxes, visibility, viewport
 *
 * 11-step pipeline: buildAxTree → enrichFromDOM → enrichFromSnapshot →
 *   pruneEmpty → flattenChains → removeRedundantText → filterViewport →
 *   collapseRepeatingLists → assignRefs → renderSnapshot → trimToSize
 */

import type { EnrichedSnapshotResult, SnapshotOptions } from './types.js';
import { cleanUrl } from './contentExtractor.js';

// --- Interfaces ---

interface EnrichedNode {
  axNodeId: string;
  role: string;
  name: string;
  value: string;
  description: string;
  level?: number;
  states: Set<string>;
  tagName: string;
  backendNodeId: number;
  attributes: { placeholder?: string; type?: string; href?: string; src?: string; 'data-testid'?: string };
  isClickable: boolean;
  isEditable: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  isVisible: boolean;
  isInViewport: boolean;
  children: EnrichedNode[];
  parent: EnrichedNode | null;
  ref?: string;
  collapsedCount?: number;
}

interface ViewportInfo {
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
}

interface PageLike {
  url(): string;
  title(): Promise<string>;
  evaluate?(fn: any, ...args: any[]): Promise<any>;
  context?(): any;
}

// --- Role Sets ---

const KEEP_ROLES = new Set([
  'link', 'heading', 'button', 'textbox', 'searchbox',
  'row', 'cell', 'columnheader', 'rowheader',
  'StaticText', 'image', 'img',
  'combobox', 'checkbox', 'radio',
  'tab', 'tablist',
  'list', 'listitem',
  'option', 'switch', 'slider', 'spinbutton',
  'menu', 'menuitem',
  'navigation', 'main', 'form', 'search',
  'dialog', 'alertdialog', 'alert',
  'tree', 'treeitem', 'grid',
]);

const INTERACTIVE_ROLES = new Set([
  'link', 'button', 'textbox', 'searchbox',
  'combobox', 'checkbox', 'radio',
  'tab', 'option', 'switch', 'slider', 'spinbutton',
  'menuitem', 'treeitem',
  'clickable',
]);

const SKIP_ROLES = new Set([
  'InlineTextBox',
  'LayoutTable', 'LayoutTableCell', 'LayoutTableRow',
]);

const LANDMARK_ROLES = new Set([
  'navigation', 'main', 'banner', 'contentinfo',
  'form', 'search', 'region', 'complementary',
]);

const FLATTENING_ROLES = new Set([
  'generic', 'none', 'group', 'presentation',
]);

const LIVE_REGION_ROLES = new Set(['alert', 'alertdialog', 'status', 'log']);

// --- Module state ---

let snapshotVersion = 0;

// --- Public entry point ---

export async function getEnrichedSnapshot(
  page: PageLike,
  options: SnapshotOptions = {},
): Promise<EnrichedSnapshotResult> {
  const { rootSelector, mode = 'viewport', maxChars = 50000 } = options;

  const cdpSession = await (page as any).context().newCDPSession(page);
  try {
    snapshotVersion++;
    const currentVersion = snapshotVersion;

    // Step 0: Parallel CDP calls + viewport info
    const [cdpData, viewportInfo] = await Promise.all([
      fetchCDPData(cdpSession, rootSelector),
      getViewportInfo(page),
    ]);

    const { axNodes, domRoot, snapshot: domSnapshot, scopedRootBackendNodeId } = cdpData;

    if (!axNodes || axNodes.length === 0) {
      return {
        snapshot: '(empty page — no accessible elements)',
        refMap: new Map(),
        meta: buildMeta(currentVersion, page, viewportInfo, mode, 0, 0, false),
      };
    }

    let pageOrigin = '';
    try {
      const currentUrl = page.url();
      if (currentUrl && currentUrl !== 'about:blank') {
        pageOrigin = new URL(currentUrl).origin;
      }
    } catch {}

    // Step 1: Build AX tree
    const { roots, nodeMap } = buildAxTree(axNodes, scopedRootBackendNodeId);
    const totalElements = nodeMap.size;

    // Step 2: Enrich from DOM
    const domLookup = buildDOMLookup(domRoot);
    const { boundsMap, styleMap } = buildSnapshotLookups(domSnapshot);
    enrichFromDOM(nodeMap, domLookup, styleMap);

    // Step 3: Enrich from DOMSnapshot
    enrichFromSnapshot(nodeMap, boundsMap, viewportInfo.viewport, viewportInfo.scroll);

    // Steps 4-6: Prune
    let processedRoots = roots;
    for (const root of processedRoots) {
      removeRedundantText(root);
    }
    processedRoots = processedRoots
      .map(r => pruneEmpty(r))
      .filter((r): r is EnrichedNode => r !== null);
    for (const root of processedRoots) {
      flattenChains(root);
    }

    // Step 7: Viewport filtering
    if (mode === 'viewport') {
      processedRoots = filterViewport(processedRoots, viewportInfo.viewport, viewportInfo.scroll, 200);
    }

    // Step 8: Collapse repeating lists
    for (const root of processedRoots) {
      collapseRepeatingLists(root);
    }

    // Step 9: Assign refs
    assignRefs(processedRoots, mode);

    // Step 10: Render
    const lines = renderSnapshot(processedRoots, pageOrigin, mode);

    // Add scroll hints for viewport mode
    if (mode === 'viewport') {
      const { scroll, viewport } = viewportInfo;
      const hints: string[] = [];
      if (scroll.y > 0) hints.push(`${scroll.y}px above`);
      // We don't know total page height from CDP easily, so just note if scrolled
      if (scroll.y > 0 || scroll.x > 0) {
        lines.push(`--- scrollable: ${hints.join(', ')} ---`);
      }
    }

    // Step 11: Trim to size
    const { result: trimmedLines, truncated } = trimToSize(lines, maxChars);

    // Count rendered elements
    let renderedElements = 0;
    const countNodes = (node: EnrichedNode) => {
      renderedElements++;
      for (const child of node.children) countNodes(child);
    };
    for (const root of processedRoots) countNodes(root);

    // Build refMap
    const refMap = new Map<string, any>();
    const collectRefs = (node: EnrichedNode) => {
      if (node.ref) {
        refMap.set(node.ref, {
          role: node.role,
          name: node.name,
          value: node.value,
          nodeId: node.axNodeId,
          backendDOMNodeId: node.backendNodeId,
          bounds: node.bounds,
        });
      }
      for (const child of node.children) collectRefs(child);
    };
    for (const root of processedRoots) collectRefs(root);

    const snapshot = trimmedLines.join('\n');

    return {
      snapshot: snapshot || '(no interesting accessible elements found)',
      refMap,
      meta: buildMeta(currentVersion, page, viewportInfo, mode, totalElements, renderedElements, truncated),
    };
  } finally {
    await cdpSession.detach().catch(() => {});
  }
}

// --- CDP Data Fetching ---

async function fetchCDPData(cdp: any, rootSelector?: string) {
  const [axResult, domResult, snapshotResult] = await Promise.all([
    cdp.send('Accessibility.getFullAXTree'),
    cdp.send('DOM.getDocument', { depth: -1, pierce: true }),
    cdp.send('DOMSnapshot.captureSnapshot', {
      computedStyles: ['display', 'visibility', 'opacity', 'cursor', 'pointer-events'],
      includeDOMRects: true,
    }),
  ]);

  let scopedRootBackendNodeId: number | null = null;
  if (rootSelector) {
    try {
      const selectors = rootSelector.split(',').map((s: string) => s.trim());
      for (const sel of selectors) {
        try {
          const { nodeId: domNodeId } = await cdp.send('DOM.querySelector', {
            nodeId: domResult.root.nodeId, selector: sel,
          });
          if (domNodeId) {
            const { node: domNode } = await cdp.send('DOM.describeNode', { nodeId: domNodeId });
            scopedRootBackendNodeId = domNode.backendNodeId;
            break;
          }
        } catch {}
      }
    } catch {}
  }

  return {
    axNodes: axResult.nodes,
    domRoot: domResult.root,
    snapshot: snapshotResult,
    scopedRootBackendNodeId,
  };
}

async function getViewportInfo(page: PageLike): Promise<ViewportInfo> {
  if (!page.evaluate) {
    return { viewport: { width: 1920, height: 1080 }, scroll: { x: 0, y: 0 } };
  }
  try {
    return await page.evaluate(() => ({
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroll: { x: window.scrollX, y: window.scrollY },
    }));
  } catch {
    return { viewport: { width: 1920, height: 1080 }, scroll: { x: 0, y: 0 } };
  }
}

// --- Step 1: Build AX Tree ---

function buildAxTree(
  axNodes: any[],
  scopedRootBackendNodeId: number | null,
): { roots: EnrichedNode[]; nodeMap: Map<number, EnrichedNode> } {
  const axMap = new Map<string, any>();
  const childrenMap = new Map<string, string[]>();
  const parentMap = new Map<string, string>();

  for (const node of axNodes) {
    axMap.set(node.nodeId, node);
    if (node.childIds) {
      childrenMap.set(node.nodeId, node.childIds);
      for (const childId of node.childIds) {
        parentMap.set(childId, node.nodeId);
      }
    }
  }

  const nodeMap = new Map<number, EnrichedNode>();
  const enrichedMap = new Map<string, EnrichedNode>();

  function createEnrichedNode(axNode: any): EnrichedNode {
    const role = axNode.role?.value || 'generic';
    const name = axNode.name?.value || '';
    const value = axNode.value?.value || '';
    const description = axNode.description?.value || '';

    const node: EnrichedNode = {
      axNodeId: axNode.nodeId,
      role,
      name,
      value,
      description,
      level: extractLevel(axNode),
      states: extractStates(axNode),
      tagName: '',
      backendNodeId: axNode.backendDOMNodeId || 0,
      attributes: {},
      isClickable: false,
      isEditable: false,
      isVisible: true,
      isInViewport: true,
      children: [],
      parent: null,
    };

    if (node.backendNodeId) {
      nodeMap.set(node.backendNodeId, node);
    }
    enrichedMap.set(axNode.nodeId, node);

    return node;
  }

  // Build all nodes first
  for (const axNode of axNodes) {
    createEnrichedNode(axNode);
  }

  // Wire parent-child
  for (const axNode of axNodes) {
    const parent = enrichedMap.get(axNode.nodeId);
    if (!parent) continue;
    const childIds = childrenMap.get(axNode.nodeId) || [];
    for (const childId of childIds) {
      const child = enrichedMap.get(childId);
      if (child) {
        child.parent = parent;
        parent.children.push(child);
      }
    }
  }

  // Find roots
  let roots: EnrichedNode[] = [];
  if (scopedRootBackendNodeId) {
    const scopedRoot = nodeMap.get(scopedRootBackendNodeId);
    if (scopedRoot) {
      roots = [scopedRoot];
    }
  }

  if (roots.length === 0) {
    for (const axNode of axNodes) {
      if (!parentMap.has(axNode.nodeId)) {
        const node = enrichedMap.get(axNode.nodeId);
        if (node) roots.push(node);
      }
    }
  }

  return { roots, nodeMap };
}

// --- Step 2: Enrich from DOM ---

function buildDOMLookup(domRoot: any): Map<number, any> {
  const lookup = new Map<number, any>();

  function walk(node: any) {
    if (node.backendNodeId) {
      lookup.set(node.backendNodeId, node);
    }
    if (node.children) {
      for (const child of node.children) walk(child);
    }
    if (node.shadowRoots) {
      for (const sr of node.shadowRoots) walk(sr);
    }
    if (node.contentDocument) {
      walk(node.contentDocument);
    }
  }

  walk(domRoot);
  return lookup;
}

function buildSnapshotLookups(snapshot: any): {
  boundsMap: Map<number, { x: number; y: number; width: number; height: number }>;
  styleMap: Map<number, Record<string, string>>;
} {
  const boundsMap = new Map<number, { x: number; y: number; width: number; height: number }>();
  const styleMap = new Map<number, Record<string, string>>();

  if (!snapshot || !snapshot.documents) {
    return { boundsMap, styleMap };
  }

  const styleKeys = snapshot.strings || [];

  for (const doc of snapshot.documents) {
    const nodes = doc.nodes;
    const layout = doc.layout;
    if (!nodes || !layout) continue;

    const backendNodeIds = nodes.backendNodeId || [];
    const layoutNodeIndex = layout.nodeIndex || [];
    const bounds = layout.bounds || [];
    const styles = layout.styles || [];

    // Build nodeIndex → backendNodeId mapping
    for (let i = 0; i < layoutNodeIndex.length; i++) {
      const domIdx = layoutNodeIndex[i];
      const backendId = backendNodeIds[domIdx];
      if (backendId === undefined) continue;

      // Bounds: [x, y, width, height]
      if (bounds[i] && bounds[i].length >= 4) {
        boundsMap.set(backendId, {
          x: bounds[i][0],
          y: bounds[i][1],
          width: bounds[i][2],
          height: bounds[i][3],
        });
      }

      // Styles
      if (styles[i]) {
        const computedProps = snapshot.documents[0]?.layout?.styles ? doc.layout.styles[i] : styles[i];
        if (computedProps) {
          const styleObj: Record<string, string> = {};
          const requestedProps = ['display', 'visibility', 'opacity', 'cursor', 'pointer-events'];
          for (let j = 0; j < computedProps.length && j < requestedProps.length; j++) {
            const valIdx = computedProps[j];
            if (valIdx !== undefined && styleKeys[valIdx] !== undefined) {
              styleObj[requestedProps[j]] = styleKeys[valIdx];
            }
          }
          styleMap.set(backendId, styleObj);
        }
      }
    }
  }

  return { boundsMap, styleMap };
}

function enrichFromDOM(
  nodeMap: Map<number, EnrichedNode>,
  domLookup: Map<number, any>,
  styleMap: Map<number, Record<string, string>>,
): void {
  for (const [backendId, node] of nodeMap) {
    const domNode = domLookup.get(backendId);
    if (!domNode) continue;

    // Tag name
    node.tagName = (domNode.nodeName || '').toLowerCase();

    // Attributes
    if (domNode.attributes) {
      const attrs = parseAttributes(domNode.attributes);
      if (attrs.placeholder) node.attributes.placeholder = attrs.placeholder;
      if (attrs.type) node.attributes.type = attrs.type;
      if (attrs.href) node.attributes.href = attrs.href;
      if (attrs.src) node.attributes.src = attrs.src;
      if (attrs['data-testid']) node.attributes['data-testid'] = attrs['data-testid'];
    }

    // Clickability & editability detection
    const styles = styleMap.get(backendId);
    const clickable = detectClickability(node, domNode, styles);
    node.isClickable = clickable;
    node.isEditable = domNode.nodeName === 'TEXTAREA' ||
      (domNode.nodeName === 'INPUT' && !['hidden', 'submit', 'button', 'reset', 'image'].includes(node.attributes.type || '')) ||
      (domNode.attributes && domNode.attributes.includes('contenteditable'));

    // Promote clickable generic/none nodes
    if (node.isClickable && FLATTENING_ROLES.has(node.role) && !KEEP_ROLES.has(node.role)) {
      // Map tag names to semantic roles where possible
      const tagRoleMap: Record<string, string> = {
        tr: 'row', td: 'cell', th: 'columnheader',
        li: 'listitem', div: 'clickable', span: 'clickable',
        a: 'link', section: 'clickable', article: 'clickable',
      };
      node.role = tagRoleMap[node.tagName] || 'clickable';
    }
  }
}

function detectClickability(node: EnrichedNode, domNode: any, styles?: Record<string, string>): boolean {
  // Already interactive by role
  if (INTERACTIVE_ROLES.has(node.role)) return true;

  const attrs = domNode.attributes || [];

  // onclick handler
  for (let i = 0; i < attrs.length; i += 2) {
    const attrName = (attrs[i] || '').toLowerCase();
    if (attrName === 'onclick' || attrName === 'onmousedown' || attrName === 'onmouseup' ||
        attrName === 'ontouchstart' || attrName === 'jsaction') {
      return true;
    }
  }

  // tabindex (not -1)
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === 'tabindex') {
      const val = attrs[i + 1];
      if (val !== '-1') return true;
    }
  }

  // role attribute indicating interactivity
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === 'role') {
      if (INTERACTIVE_ROLES.has(attrs[i + 1])) return true;
    }
  }

  // contenteditable
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === 'contenteditable' && attrs[i + 1] !== 'false') return true;
  }

  // cursor:pointer from computed styles
  if (styles) {
    if (styles.cursor === 'pointer' && styles['pointer-events'] !== 'none') return true;
  }

  return false;
}

// --- Step 3: Enrich from DOMSnapshot ---

function enrichFromSnapshot(
  nodeMap: Map<number, EnrichedNode>,
  boundsMap: Map<number, { x: number; y: number; width: number; height: number }>,
  viewport: { width: number; height: number },
  scroll: { x: number; y: number },
): void {
  for (const [backendId, node] of nodeMap) {
    const bounds = boundsMap.get(backendId);
    if (bounds) {
      node.bounds = bounds;
      // Check visibility: zero-size elements are hidden
      node.isVisible = bounds.width > 0 && bounds.height > 0;
      // Check viewport intersection (with some margin)
      node.isInViewport = rectsIntersect(
        bounds,
        { x: scroll.x, y: scroll.y, width: viewport.width, height: viewport.height },
      );
    }
    // If no bounds found, assume visible and in viewport (safe default)
  }
}

// --- Step 4: Prune empty containers ---

function pruneEmpty(node: EnrichedNode): EnrichedNode | null {
  // Recursively prune children first
  node.children = node.children
    .map(child => pruneEmpty(child))
    .filter((child): child is EnrichedNode => child !== null);

  // Skip roles we always discard
  if (SKIP_ROLES.has(node.role)) {
    // But pass through children
    if (node.children.length > 0) {
      for (const child of node.children) child.parent = node.parent;
      return node.children.length === 1 ? node.children[0] : null;
    }
    return null;
  }

  // Keep if it has a meaningful role
  if (KEEP_ROLES.has(node.role) || INTERACTIVE_ROLES.has(node.role) || node.role === 'clickable') {
    return node;
  }

  // Keep if it has a name and children (container with label)
  if (node.name && node.children.length > 0) {
    return node;
  }

  // Generic/none nodes without name, ref, or children: remove (pass children up)
  if (!node.name && !node.ref && node.children.length === 0) {
    return null;
  }

  // Pass children through
  if (node.children.length > 0) {
    if (node.children.length === 1) {
      const child = node.children[0];
      child.parent = node.parent;
      return child;
    }
    // Multiple children but no name — keep as container
    return node;
  }

  return null;
}

// --- Step 5: Flatten single-child chains ---

function flattenChains(node: EnrichedNode): void {
  // Recurse first
  for (const child of node.children) {
    flattenChains(child);
  }

  // Flatten: if this node is a flattening role, has single child, and has no name
  if (FLATTENING_ROLES.has(node.role) && !node.name && node.children.length === 1) {
    const child = node.children[0];
    // Absorb child into this node's parent
    if (node.parent) {
      const idx = node.parent.children.indexOf(node);
      if (idx !== -1) {
        node.parent.children[idx] = child;
        child.parent = node.parent;
      }
    }
  }
}

// --- Step 6: Remove redundant text ---

function removeRedundantText(node: EnrichedNode): void {
  // Remove children whose text exactly matches this node's name
  if (node.name) {
    node.children = node.children.filter(child => {
      if (child.role === 'StaticText' && child.name === node.name && child.children.length === 0) {
        return false;
      }
      return true;
    });
  }

  for (const child of node.children) {
    removeRedundantText(child);
  }
}

// --- Step 7: Viewport filtering ---

function filterViewport(
  roots: EnrichedNode[],
  viewport: { width: number; height: number },
  scroll: { x: number; y: number },
  margin: number,
): EnrichedNode[] {
  const expandedViewport = {
    x: scroll.x - margin,
    y: scroll.y - margin,
    width: viewport.width + margin * 2,
    height: viewport.height + margin * 2,
  };

  function nodeIsRelevant(node: EnrichedNode): boolean {
    // Always keep landmarks and headings for structure
    if (LANDMARK_ROLES.has(node.role)) return true;
    if (node.role === 'heading') return true;

    // Keep if in viewport or no bounds (safe default)
    if (!node.bounds) return true;
    if (rectsIntersect(node.bounds, expandedViewport)) return true;

    // Keep if any child is relevant
    return node.children.some(c => nodeIsRelevant(c));
  }

  function filterNode(node: EnrichedNode): EnrichedNode | null {
    if (!nodeIsRelevant(node)) return null;

    node.children = node.children
      .map(c => filterNode(c))
      .filter((c): c is EnrichedNode => c !== null);

    return node;
  }

  return roots
    .map(r => filterNode(r))
    .filter((r): r is EnrichedNode => r !== null);
}

// --- Step 8: Collapse repeating lists ---

function collapseRepeatingLists(node: EnrichedNode): void {
  // Recurse first
  for (const child of node.children) {
    collapseRepeatingLists(child);
  }

  if (node.children.length <= 10) return;

  // Check if children have same structure (same role)
  const firstRole = node.children[0]?.role;
  if (!firstRole) return;
  const allSameRole = node.children.every(c => c.role === firstRole);
  if (!allSameRole) return;

  // Collapse: keep first 10, count rest
  const collapsed = node.children.length - 10;
  node.children = node.children.slice(0, 10);
  node.collapsedCount = collapsed;
}

// --- Step 9: Assign refs ---

function assignRefs(roots: EnrichedNode[], mode: string): void {
  let counter = 0;

  function walk(node: EnrichedNode) {
    const shouldRef = mode === 'interactive'
      ? (INTERACTIVE_ROLES.has(node.role) || node.role === 'clickable')
      : (INTERACTIVE_ROLES.has(node.role) || node.role === 'clickable');

    if (shouldRef) {
      node.ref = `e${++counter}`;
    }

    for (const child of node.children) {
      walk(child);
    }
  }

  for (const root of roots) walk(root);
}

// --- Step 10: Render snapshot ---

function renderSnapshot(roots: EnrichedNode[], pageOrigin: string, mode: string): string[] {
  const lines: string[] = [];
  const alerts: string[] = [];

  // Collect live regions first
  function collectAlerts(node: EnrichedNode) {
    if (LIVE_REGION_ROLES.has(node.role) && node.name) {
      alerts.push(`! [${node.role}] ${node.name}`);
    }
    for (const child of node.children) collectAlerts(child);
  }
  for (const root of roots) collectAlerts(root);

  // Add alerts at top
  for (const alert of alerts) {
    lines.push(alert);
  }
  if (alerts.length > 0) lines.push('');

  if (mode === 'interactive') {
    // Flat list: only refs + headings
    function walkInteractive(node: EnrichedNode) {
      if (node.ref || node.role === 'heading') {
        lines.push(renderNodeLine(node, 0, pageOrigin));
      }
      for (const child of node.children) walkInteractive(child);
    }
    for (const root of roots) walkInteractive(root);
  } else {
    // Hierarchical rendering
    function walkHierarchical(node: EnrichedNode, depth: number) {
      // Skip rendering live regions inline (already at top)
      if (LIVE_REGION_ROLES.has(node.role) && node.name && depth === 0) {
        // Still render children
        for (const child of node.children) walkHierarchical(child, depth);
        return;
      }

      const line = renderNodeLine(node, depth, pageOrigin);
      if (line) lines.push(line);

      for (const child of node.children) {
        walkHierarchical(child, depth + 1);
      }

      if (node.collapsedCount) {
        const indent = '  '.repeat(depth + 1);
        lines.push(`${indent}... (${node.collapsedCount} more)`);
      }
    }

    for (const root of roots) {
      walkHierarchical(root, 0);
    }
  }

  return lines;
}

function renderNodeLine(node: EnrichedNode, depth: number, pageOrigin: string): string {
  const indent = '  '.repeat(depth);

  // Text nodes render differently
  if (node.role === 'StaticText') {
    const text = (node.name || '').length > 150 ? node.name.slice(0, 147) + '...' : node.name;
    if (!text || text.length <= 2) return '';
    return `${indent}- text: ${text}`;
  }

  const parts: string[] = [];

  // Role
  const displayRole = node.role === 'img' ? 'image' : node.role;
  parts.push(displayRole);

  // Name
  if (node.name) {
    parts.push(`"${node.name}"`);
  }

  // Ref
  if (node.ref) {
    parts.push(`[${node.ref}]`);
  }

  // Heading level
  if (node.role === 'heading' && node.level) {
    parts.push(`[level=${node.level}]`);
  }

  // URL (relative for same-origin)
  const href = node.attributes.href;
  if (href) {
    try {
      const cleaned = cleanUrl(href);
      if (pageOrigin && cleaned.startsWith(pageOrigin)) {
        parts.push(`→ ${cleaned.slice(pageOrigin.length) || '/'}`);
      } else {
        parts.push(`→ ${cleaned}`);
      }
    } catch {
      parts.push(`→ ${href}`);
    }
  }

  // Value
  if (node.value && node.value !== node.name) {
    parts.push(`value="${node.value}"`);
  }

  // Input type (only notable ones)
  const notableTypes = new Set(['email', 'password', 'tel', 'url', 'number', 'date', 'file', 'search', 'color']);
  if (node.attributes.type && notableTypes.has(node.attributes.type)) {
    parts.push(`type=${node.attributes.type}`);
  }

  // Placeholder
  if (node.attributes.placeholder) {
    parts.push(`placeholder="${node.attributes.placeholder}"`);
  }

  // Description (if different from name)
  if (node.description && node.description !== node.name) {
    parts.push(`desc="${node.description}"`);
  }

  // States
  if (node.states.size > 0) {
    parts.push(`(${[...node.states].join(', ')})`);
  }

  // Container colon
  const hasChildren = node.children.length > 0 || (node.collapsedCount && node.collapsedCount > 0);
  const suffix = hasChildren ? ':' : '';

  return `${indent}- ${parts.join(' ')}${suffix}`;
}

// --- Step 11: Trim to size ---

function trimToSize(lines: string[], maxChars: number): { result: string[]; truncated: boolean } {
  let total = lines.reduce((sum, l) => sum + l.length + 1, 0);
  if (total <= maxChars) return { result: lines, truncated: false };

  // Pass 1: Remove text lines
  let filtered = lines.filter(l => {
    if (l.trimStart().startsWith('- text:')) {
      total -= l.length + 1;
      return total > maxChars ? false : true;
    }
    return true;
  });
  total = filtered.reduce((sum, l) => sum + l.length + 1, 0);
  if (total <= maxChars) return { result: filtered, truncated: true };

  // Pass 2: Shorten URLs
  filtered = filtered.map(l => {
    if (l.includes('→ http')) {
      return l.replace(/→ https?:\/\/[^\s]+/g, (match) => {
        try {
          const url = new URL(match.slice(2).trim());
          return `→ ${url.pathname}`;
        } catch {
          return match;
        }
      });
    }
    return l;
  });
  total = filtered.reduce((sum, l) => sum + l.length + 1, 0);
  if (total <= maxChars) return { result: filtered, truncated: true };

  // Pass 3: Remove deep nodes (depth > 4)
  filtered = filtered.filter(l => {
    const stripped = l.replace(/^(\s*)/, '');
    const indent = l.length - stripped.length;
    return indent <= 8; // 4 levels * 2 spaces
  });
  total = filtered.reduce((sum, l) => sum + l.length + 1, 0);
  if (total <= maxChars) return { result: filtered, truncated: true };

  // Pass 4: Remove non-interactive landmarks
  filtered = filtered.filter(l => {
    const trimmed = l.trimStart();
    if (trimmed.startsWith('- navigation') || trimmed.startsWith('- complementary') ||
        trimmed.startsWith('- contentinfo') || trimmed.startsWith('- banner')) {
      if (!trimmed.includes('[e')) return false;
    }
    return true;
  });
  total = filtered.reduce((sum, l) => sum + l.length + 1, 0);
  if (total <= maxChars) return { result: filtered, truncated: true };

  // Pass 5: Hard truncate
  const result: string[] = [];
  let running = 0;
  for (const line of filtered) {
    if (running + line.length + 1 > maxChars - 50) {
      result.push(`... (truncated, ${filtered.length - result.length} more lines)`);
      break;
    }
    result.push(line);
    running += line.length + 1;
  }

  return { result, truncated: true };
}

// --- Helpers ---

function extractStates(axNode: any): Set<string> {
  const states = new Set<string>();
  if (!axNode.properties) return states;
  for (const prop of axNode.properties) {
    if (prop.name === 'checked' && prop.value?.value === 'true') states.add('checked');
    if (prop.name === 'disabled' && prop.value?.value === true) states.add('disabled');
    if (prop.name === 'expanded') states.add(prop.value?.value ? 'expanded' : 'collapsed');
    if (prop.name === 'pressed' && prop.value?.value === 'true') states.add('pressed');
    if (prop.name === 'required' && prop.value?.value === true) states.add('required');
    if (prop.name === 'focused' && prop.value?.value === true) states.add('focused');
  }
  return states;
}

function extractLevel(axNode: any): number | undefined {
  if (!axNode.properties) return undefined;
  for (const prop of axNode.properties) {
    if (prop.name === 'level' && prop.value?.value !== undefined) {
      return Number(prop.value.value);
    }
  }
  return undefined;
}

function parseAttributes(attrArray: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  if (!attrArray) return result;
  for (let i = 0; i < attrArray.length; i += 2) {
    result[attrArray[i]] = attrArray[i + 1] || '';
  }
  return result;
}

function rectsIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return !(
    a.x + a.width < b.x ||
    b.x + b.width < a.x ||
    a.y + a.height < b.y ||
    b.y + b.height < a.y
  );
}

function buildMeta(
  version: number,
  page: PageLike,
  viewportInfo: ViewportInfo,
  mode: 'viewport' | 'full' | 'interactive',
  totalElements: number,
  renderedElements: number,
  truncated: boolean,
): EnrichedSnapshotResult['meta'] {
  let url = '';
  let title = '';
  try { url = page.url(); } catch {}
  // title is async, set synchronously from url for now; caller can override
  return {
    snapshotVersion: version,
    url,
    title,
    viewport: viewportInfo.viewport,
    scroll: viewportInfo.scroll,
    totalElements,
    renderedElements,
    truncated,
    mode,
  };
}
