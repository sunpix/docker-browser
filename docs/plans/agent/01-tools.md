# Browser Agent — Tool Definitions

**Depends on**: `snapshotBuilder.ts`, `contentExtractor.ts`

## Design Principles

1. **Minimal tool set**: 11 tools handle 95%+ of browser tasks. More tools = more decision paralysis for the LLM.
2. **Ref-based targeting**: Interactive elements are referenced by snapshot refs (`e1`, `e2`). No CSS selectors, no XPath.
3. **Every action returns a snapshot**: After click/type/navigate, the agent automatically gets a fresh a11y tree — it always knows the current page state.
4. **Deterministic where possible**: navigate, scroll, wait, press_key skip LLM reasoning entirely at the tool level.
5. **Error messages guide recovery**: Tool errors include available refs, current URL, and suggestions.

## Tool Inventory

### Core Tools (always available)

| # | Tool | Purpose | LLM calls? |
|---|------|---------|------------|
| 1 | `snapshot` | Get current page accessibility tree | No |
| 2 | `navigate` | Go to a URL | No |
| 3 | `click` | Click element by ref | No |
| 4 | `type` | Type text into input by ref | No |
| 5 | `select_option` | Select dropdown option by ref | No |
| 6 | `press_key` | Press keyboard key/combo | No |
| 7 | `scroll` | Scroll page up/down | No |
| 8 | `wait` | Wait for content to load | No |
| 9 | `go_back` | Browser history back | No |
| 10 | `extract_content` | Get page content (markdown/json/links) | No |
| 11 | `done` | Signal task completion with result | No |

None of the tools make LLM calls — they're pure browser operations. The only LLM call is the agent's own reasoning in the loop.

## Tool Schemas (Zod)

```typescript
import { z } from 'zod';
import { tool } from 'ai';

// ─── 1. snapshot ───
// Primary observation tool. Returns the a11y tree with refs.
// The agent MUST call this to see the page.

const snapshot = tool({
  description:
    'Get an accessibility tree snapshot of the current page. ' +
    'Returns a structured text tree of visible elements with roles, names, and ref IDs (e1, e2, ...). ' +
    'Interactive elements have refs you can use with click(), type(), and select_option(). ' +
    'Always take a snapshot after navigation or when you need to see the current page state. ' +
    'Use mode="interactive" for a compact list of only actionable elements.',
  parameters: z.object({
    mode: z.enum(['viewport', 'full', 'interactive']).optional()
      .describe('viewport=visible area (default), full=entire page, interactive=flat list of refs only'),
  }),
});

// ─── 2. navigate ───

const navigate = tool({
  description:
    'Navigate the browser to a URL. Waits for the page to load (domcontentloaded). ' +
    'Returns the final URL (after redirects), page title, and an accessibility snapshot. ' +
    'Use this when you need to go to a specific website or page.',
  parameters: z.object({
    url: z.string().describe('Full URL including protocol (e.g., https://example.com)'),
  }),
});

// ─── 3. click ───

const click = tool({
  description:
    'Click an interactive element by its ref ID from the accessibility snapshot (e.g., "e5"). ' +
    'Use for buttons, links, checkboxes, radio buttons, tabs, and any clickable element. ' +
    'The ref must come from the most recent snapshot — if the page changed, take a new snapshot first. ' +
    'Returns confirmation of what was clicked and a fresh accessibility snapshot.',
  parameters: z.object({
    ref: z.string().describe('Element reference ID from the snapshot (e.g., "e5")'),
  }),
});

// ─── 4. type ───

const type = tool({
  description:
    'Type text into an input field identified by its ref ID. ' +
    'By default, clears the field first (set clear=false to append). ' +
    'Set submit=true to press Enter after typing (useful for search forms). ' +
    'Works with text inputs, textareas, and contenteditable elements.',
  parameters: z.object({
    ref: z.string().describe('Element reference ID for the input field (e.g., "e3")'),
    text: z.string().describe('Text to type'),
    clear: z.boolean().optional().describe('Clear existing text first (default: true)'),
    submit: z.boolean().optional().describe('Press Enter after typing (default: false)'),
  }),
});

// ─── 5. select_option ───

const select_option = tool({
  description:
    'Select an option from a <select> dropdown by its ref ID. ' +
    'The value should match either the option value or the visible text.',
  parameters: z.object({
    ref: z.string().describe('Element reference ID for the select element'),
    value: z.string().describe('Value or visible text of the option to select'),
  }),
});

// ─── 6. press_key ───

const press_key = tool({
  description:
    'Press a keyboard key or key combination. ' +
    'Use for Enter, Tab, Escape, ArrowDown, ArrowUp, Backspace, Delete, ' +
    'or combinations like Control+a, Control+c, Control+v.',
  parameters: z.object({
    key: z.string().describe('Key name or combination (e.g., "Enter", "Tab", "Control+a")'),
  }),
});

// ─── 7. scroll ───

const scroll = tool({
  description:
    'Scroll the page up or down. Use when content is below the visible viewport. ' +
    'The accessibility snapshot shows scroll hints like "--- scrollable: 800px below ---". ' +
    'Default scroll amount is one viewport height.',
  parameters: z.object({
    direction: z.enum(['up', 'down']).describe('Scroll direction'),
    amount: z.number().optional().describe('Pixels to scroll (default: viewport height)'),
  }),
});

// ─── 8. wait ───

const wait = tool({
  description:
    'Wait for a specified duration. Use after actions that trigger dynamic content loading ' +
    '(e.g., AJAX requests, animations, page transitions). Max 10 seconds.',
  parameters: z.object({
    ms: z.number().describe('Milliseconds to wait (max 10000)'),
  }),
});

// ─── 9. go_back ───

const go_back = tool({
  description:
    'Navigate back in browser history. Equivalent to clicking the browser back button. ' +
    'Returns the new page URL, title, and a fresh accessibility snapshot.',
  parameters: z.object({}),
});

// ─── 10. extract_content ───

const extract_content = tool({
  description:
    'Extract page content in a specific format. Use this when you need to READ the page content ' +
    '(article text, structured data, all links) rather than interact with elements. ' +
    'For interaction, use snapshot() instead. ' +
    'Formats: markdown (article text), html (raw), json (structured metadata), links (all URLs), atree (full a11y tree).',
  parameters: z.object({
    format: z.enum(['markdown', 'html', 'json', 'links', 'atree'])
      .describe('Output format'),
    scope: z.enum(['article', 'full']).optional()
      .describe('article=main content only (default), full=entire page'),
  }),
});

// ─── 11. done ───

const done = tool({
  description:
    'Signal that the task is complete. Provide a summary of what was accomplished and any results. ' +
    'Call this when you have gathered the information or completed the action the user asked for. ' +
    'After calling done(), the agent loop stops.',
  parameters: z.object({
    result: z.string().describe('Final result summary for the user'),
  }),
});
```

## Tool Execution: Ref Resolution

The critical implementation detail is resolving `ref` IDs to DOM elements for interaction.

### Flow

```
Agent calls: click({ ref: "e5" })
    │
    ▼
1. Get latest refMap from snapshotBuilder
    │  refMap.get("e5") → { backendNodeId: 42, role: "button", name: "Submit", bounds: {x,y,w,h} }
    │
    ▼
2. Resolve to coordinates via CDP
    │  DOM.getBoxModel({ backendNodeId: 42 }) → content quad → center point
    │
    ▼
3. Execute via CDP Input events
    │  Input.dispatchMouseEvent({ type: "mousePressed", x: 450, y: 320 })
    │  Input.dispatchMouseEvent({ type: "mouseReleased", x: 450, y: 320 })
    │
    ▼
4. Wait briefly for page reaction (300ms)
    │
    ▼
5. Take fresh snapshot, return to agent
```

### Why CDP Input Events (Not Playwright Locators)

The agent targets elements by `backendNodeId` from the a11y tree. Converting this to a Playwright locator would require generating a CSS selector or using `page.evaluateHandle()` — both fragile. Instead:

- **CDP `DOM.getBoxModel`** gives us exact coordinates from `backendNodeId`
- **CDP `Input.dispatchMouseEvent`** clicks at those coordinates
- **CDP `DOM.focus`** + `Input.insertText` for typing
- This is exactly what the Claude Chrome extension does

### For Type Operations

```
Agent calls: type({ ref: "e3", text: "hello", clear: true })
    │
    ▼
1. refMap.get("e3") → { backendNodeId: 17, role: "textbox", ... }
    │
    ▼
2. CDP DOM.focus({ backendNodeId: 17 })
    │
    ▼
3. If clear: page.keyboard.press("Control+a"), page.keyboard.press("Backspace")
    │
    ▼
4. page.keyboard.type("hello", { delay: 30 })
    │
    ▼
5. Fresh snapshot → return
```

### Stale Ref Detection

Refs are tied to a specific snapshot version. If the page has changed since the last snapshot (navigation, dynamic content), refs may be stale.

```typescript
// In the tool handler:
const entry = currentRefMap.get(ref);
if (!entry) {
  throw new ToolError(
    `Element "${ref}" not found. The page may have changed. ` +
    `Take a new snapshot() to see current elements. ` +
    `Available refs: ${[...currentRefMap.keys()].slice(0, 15).join(', ')}`
  );
}
```

The error message guides the LLM to take a new snapshot, which refreshes the refMap.

## Tool Return Values

Every tool that changes page state returns a snapshot automatically:

```typescript
interface ToolResult {
  // What happened
  message: string;        // "Clicked [button] 'Submit' at (450, 320)"

  // Current page state (auto-included for navigation/interaction tools)
  url?: string;           // Current page URL
  title?: string;         // Current page title
  snapshot?: string;       // Fresh a11y tree (viewport mode)
  elementCount?: number;   // Number of interactive elements
}
```

Tools that don't change state (`extract_content`, `wait`) return their specific output without a snapshot.

## Future Tools (Not in v1)

| Tool | Purpose | Why Not v1 |
|------|---------|------------|
| `screenshot` | Take visual screenshot | No vision model support yet |
| `fill_form` | Bulk fill multiple fields | Composite; can be done with multiple `type` calls |
| `evaluate` | Run JavaScript in page | Security implications; use `/run` endpoint instead |
| `open_tab` | Open new tab | Multi-tab adds complexity |
| `hover` | Hover over element | Rare need; click works for most cases |
| `drag` | Drag and drop | Complex; rare need |
| `upload_file` | Upload to file input | Requires file path handling |
