# LLM-Optimized A11y Tree — DOM Enrichment

> How we detect interactive elements the native a11y tree misses,
> extract useful text content, and handle edge cases.

---

## 1. Clickability Detection

The native a11y tree misses elements that are interactive but lack
semantic ARIA roles. These are extremely common in modern web apps.

### What Gets Missed

| Pattern | Frequency | Example |
|---------|-----------|---------|
| `<div onclick="...">` | Very common | Card components, custom buttons |
| `<tr>` / `<td>` with click handlers | Common | Data tables with row selection |
| `<span>` or `<div>` with `cursor: pointer` | Very common | Custom UI controls |
| Elements with event delegation | Common | React/Vue click handlers on parent |
| `<label>` that toggles checkbox | Common | Form labels |
| `<div role="button">` without tabindex | Occasional | Partially accessible custom buttons |

### Detection Algorithm

```typescript
function detectClickability(
  enriched: EnrichedNode,
  domNode: Protocol.DOM.Node,
  computedStyles: Map<number, StyleData>,
): boolean {
  // Already interactive by role
  if (INTERACTIVE_ROLES.has(enriched.role)) return true;

  // Check tag-level interactivity
  const tag = enriched.tagName;
  if (['a', 'button', 'input', 'select', 'textarea', 'summary'].includes(tag)) return true;

  // Check attributes
  const attrs = parseAttributes(domNode.attributes || []);
  if (attrs.onclick) return true;
  if (attrs.tabindex && attrs.tabindex !== '-1') return true;
  if (attrs.role === 'button' || attrs.role === 'link' || attrs.role === 'tab') return true;
  if (attrs.contenteditable === 'true') return true;

  // Check computed cursor style from DOMSnapshot
  const styles = computedStyles.get(enriched.backendNodeId);
  if (styles?.cursor === 'pointer') return true;

  // Check for jsaction attribute (Google-style event delegation)
  if (attrs.jsaction) return true;

  return false;
}
```

### What DOMSnapshot.captureSnapshot Provides for Clickability

```typescript
const snapshot = await cdp.send('DOMSnapshot.captureSnapshot', {
  computedStyles: ['cursor', 'pointer-events'],
  // cursor: 'pointer' → clickable
  // pointer-events: 'none' → NOT clickable (even if cursor is pointer)
});
```

We request only two computed styles to minimize overhead. The `cursor` property
is the strongest signal for undeclared interactivity.

### Promoting Detected Clickables

When `detectClickability()` returns `true` for a node that was previously
`role: generic` (or not in the a11y tree at all), we:

1. Set `enriched.isClickable = true`
2. Assign a ref ID (`e1`, `e2`, ...)
3. Use the tag name as a fallback role: `[clickable div]` or `[clickable span]`
4. Include it in the output tree even though the native a11y tree would skip it

```typescript
// Role promotion for clickable elements without semantic roles
function getDisplayRole(node: EnrichedNode): string {
  if (node.role && node.role !== 'generic' && node.role !== 'none') {
    return node.role;
  }
  if (node.isClickable) {
    // Use meaningful tag fallback
    if (node.tagName === 'div' || node.tagName === 'span') return 'clickable';
    if (node.tagName === 'tr') return 'row';       // keep semantic meaning
    if (node.tagName === 'td') return 'cell';
    if (node.tagName === 'li') return 'listitem';
    return node.tagName || 'clickable';
  }
  return node.role || 'generic';
}
```

---

## 2. Text Content Extraction

The native a11y tree includes `StaticText` nodes, but they're often fragmented
(one per text node) and miss context that helps the LLM understand what
interactive elements do.

### Strategy: Contextual Text Inclusion

Instead of including every `StaticText` node verbatim, we include text
content **in context** — attached to the nearest meaningful parent.

```
Current output:
  [list]
    [listitem]
      [link e1] "MacBook Pro"
    [listitem]
      [link e2] "iPhone 15"

Improved output:
  [list]
    [listitem]
      [link e1] "MacBook Pro" → /products/macbook
      [text] "$2,499 — 16" M3 Pro, 18GB RAM"
    [listitem]
      [link e2] "iPhone 15" → /products/iphone
      [text] "$999 — 128GB, 5G"
```

The `[text]` lines are **sibling text content** adjacent to interactive elements.
This gives the LLM the context it needs to decide which link to click.

### Text Extraction Rules

```typescript
function extractContextText(node: EnrichedNode, domNode: Protocol.DOM.Node): string | null {
  // Only for leaf-level or near-leaf containers
  if (node.children.length > 5) return null;  // Too complex for inline text

  // Collect direct text nodes from the DOM (not element children)
  const textParts: string[] = [];
  for (const child of (domNode.children || [])) {
    if (child.nodeType === 3 /* TEXT_NODE */) {
      const text = child.nodeValue?.trim();
      if (text && text.length > 2) {
        textParts.push(text);
      }
    }
  }

  if (textParts.length === 0) return null;

  const combined = textParts.join(' ');
  // Truncate to 150 chars to prevent bloat
  return combined.length > 150 ? combined.slice(0, 147) + '...' : combined;
}
```

### When to Include Text Nodes

| Condition | Include? | Reason |
|-----------|----------|--------|
| Text > 2 chars, inside/near interactive element | Yes | LLM needs context for decisions |
| Text > 2 chars, standalone paragraph | Yes (in `full` mode) | Page content |
| Text > 2 chars, standalone paragraph | No (in `interactive` mode) | Not actionable |
| Text <= 2 chars | No | Noise (bullets, separators, whitespace) |
| Text inside `<script>`, `<style>`, `<noscript>` | No | Not content |
| Text > 150 chars in a single node | Truncate | Token budget |

---

## 3. Heading Levels

Current output: `[heading] "Products"` — no level.

New output: `[heading level=2] "Products"`

```typescript
function extractLevel(axNode: AXNode): number | undefined {
  if (!axNode.properties) return undefined;
  for (const prop of axNode.properties) {
    if (prop.name === 'level' && typeof prop.value?.value === 'number') {
      return prop.value.value;
    }
  }
  return undefined;
}
```

Heading levels are critical for LLM page comprehension. They provide hierarchy
that tells the LLM which sections contain which content, enabling accurate
drill-down decisions.

---

## 4. Placeholder and Description Text

### Placeholders

Currently missing from output. Placeholders tell the LLM what a textbox expects:

```
Current:  [textbox e3]
New:      [textbox e3] placeholder="Search products..."
```

```typescript
// From AX properties
function extractPlaceholder(axNode: AXNode): string | null {
  for (const prop of axNode.properties || []) {
    if (prop.name === 'placeholder' && prop.value?.value) {
      return prop.value.value;
    }
  }
  return null;
}

// Fallback: from DOM attributes
function extractPlaceholderFromDOM(domNode: Protocol.DOM.Node): string | null {
  const attrs = parseAttributes(domNode.attributes || []);
  return attrs.placeholder || null;
}
```

### Descriptions

ARIA descriptions provide additional context:

```
[button e5] "Submit" description="Submit your application for review"
```

Only included when the description adds information beyond the name.

---

## 5. Form Context Enrichment

Forms are one of the most common interaction targets. The LLM needs to
understand form structure to fill fields correctly.

### Input Type Annotation

```
Current:  [textbox e3] "Email"
New:      [textbox e3] "Email" type=email placeholder="you@example.com" (required)
```

Input types are extracted from DOM attributes and included when they
differ from the default (`text`):

```typescript
const NOTABLE_INPUT_TYPES = new Set([
  'email', 'password', 'tel', 'url', 'number', 'date',
  'datetime-local', 'time', 'file', 'search', 'color',
]);
```

### Select/Combobox Options

For `<select>` elements, include the options (up to 10):

```
[combobox e7] "Country" value="nl"
  [option] "Netherlands" (selected)
  [option] "Belgium"
  [option] "Germany"
  ... (47 more options)
```

---

## 6. Link URL Inclusion

Currently implemented. Keep with improvements:

```typescript
function formatUrl(url: string, pageOrigin: string): string {
  if (!url) return '';
  const cleaned = cleanUrl(url);

  // Show relative path for same-origin links (saves tokens)
  if (cleaned.startsWith(pageOrigin)) {
    return cleaned.slice(pageOrigin.length) || '/';
  }

  return cleaned;
}
```

Output:
```
[link e1] "Products" → /products
[link e2] "Partner Site" → https://partner.example.com/page
```

Same-origin links show just the path. Cross-origin links show full URL.
This saves ~30-50 tokens per page for internal navigation.

---

## 7. Image Description Inclusion

Images with meaningful alt text are included:

```
[image] "Product photo: MacBook Pro 16-inch"
```

Images without alt text are skipped unless they're inside a clickable element,
in which case they get a placeholder:

```
[link e3] "View Details"
  [image] (no description)
```

---

## 8. Table Structure

Tables need special handling to preserve their 2D structure for LLMs:

```
[table] "Price Comparison"
  [row]
    [columnheader] "Product"
    [columnheader] "Price"
    [columnheader] "Rating"
  [row]
    [cell] "Widget Pro"
    [cell] "$29.99"
    [cell] "4.5/5"
  [row]
    [cell] "Gadget Basic"
    [cell] "$14.99"
    [cell] "3.8/5"
```

Tables with clickable rows get refs on the row:

```
[table] "Search Results"
  [row e10]
    [cell] "Senior Developer"
    [cell] "Amsterdam"
    [cell] "$120k"
```

---

## 9. ARIA Live Regions

Dynamic content regions (toast notifications, loading states, error messages)
are annotated:

```
[alert] "Your session will expire in 5 minutes"
[status] "Loading results..."
[log] "3 new messages"
```

These appear at the top of the snapshot (before the page tree) so the LLM
sees them immediately.

---

## 10. Elements NOT Enriched from DOM

To keep the merge manageable and the output clean, we explicitly do NOT
pull the following from the DOM:

| Skipped | Reason |
|---------|--------|
| CSS classes | Noise; not semantic |
| Inline styles | Noise; visibility already handled via DOMSnapshot |
| Data attributes (except `data-testid`) | Too variable, rarely useful for LLM |
| Event listener details | CDP `getEventListeners` requires Debugger domain, heavy |
| Shadow DOM content | Phase 2 (complex, needs separate frame handling) |
| SVG internals | Too verbose; SVG appears as `[image]` |
