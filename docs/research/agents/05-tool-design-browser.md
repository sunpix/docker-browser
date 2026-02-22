# Tool Design for Browser Automation Agents

> Research document for FrontBrowser v3 — designing the tool layer that bridges
> natural language instructions to browser actions via CDP/Playwright.

**Date**: 2026-02-22
**Status**: Research
**Scope**: Tool schemas, DOM representation, MCP integration, provider-agnostic patterns

---

## Table of Contents

1. [Tool Design Principles](#1-tool-design-principles)
2. [Essential Browser Agent Tools](#2-essential-browser-agent-tools)
3. [DOM Representation for LLMs](#3-dom-representation-for-llms)
4. [Playwright Script Generation](#4-playwright-script-generation)
5. [MCP for Browser Tools](#5-mcp-for-browser-tools)
6. [TypeScript Tool Definition Examples](#6-typescript-tool-definition-examples)
7. [Recommendations for FrontBrowser](#7-recommendations-for-frontbrowser)

---

## 1. Tool Design Principles

### 1.1 Granularity: Atomic vs. Composite Actions

The central design tension in browser agent tools is **granularity** — how much
work should a single tool call perform?

**Atomic tools** (one action per call):
- `click(ref)`, `type(ref, text)`, `navigate(url)`
- The LLM decides every step; maximum flexibility
- Higher latency: each tool call is a round-trip to the model
- Better for exploratory tasks where the next action depends on the result

**Composite tools** (multiple actions per call):
- `fill_form(fields)`, `login(username, password)`, `search_and_extract(query)`
- Reduce tool calls, lower latency, fewer tokens consumed
- Less flexible; the LLM loses intermediate decision points

**Bulk actions** (batched atomics):
Research from the "Building Browser Agents" paper (arXiv 2511.19477) shows that
bulk actions on a 28-field form achieved **74% fewer tool calls (10 vs 38),
executed 57% faster (104.5s vs 245.1s), and consumed 41% fewer tokens** compared
to sequential single-action calls.

**Recommendation**: Expose atomic primitives as the base layer, then add composite
tools for high-frequency workflows (form filling, login flows). Support a
`bulk_actions` meta-tool that batches independent atomics:

```json
{
  "name": "bulk_actions",
  "actions": [
    { "type": "type", "ref": 1, "text": "john@example.com" },
    { "type": "type", "ref": 2, "text": "secretpassword" },
    { "type": "click", "ref": 3 }
  ]
}
```

### 1.2 JSON Schema for Tool Definitions

Every tool is defined by a JSON Schema that serves as a contract between the LLM
and the execution engine. Key principles from production experience:

**Be extremely detailed in descriptions.** Anthropic's documentation states this
is "by far the most important factor in tool performance." Aim for 3-4 sentences
minimum per tool. Describe what the tool does, when it should (and should not) be
used, what each parameter means, and what the tool returns.

**Use strict mode.** OpenAI's `strict: true` and Anthropic's schema validation
guarantee that LLM-generated arguments match the schema exactly. Benchmarks show
less than 3% overhead compared to unstructured outputs.

**Mark all fields explicitly.** Under strict mode, `additionalProperties` must be
`false`, all fields must be listed in `properties`, and required vs. optional
must be explicit. Optional fields use union types (e.g., `"type": ["string", "null"]`).

**Leverage enums for constrained choices.** Button types (`"left" | "right" | "middle"`),
format types (`"markdown" | "html" | "json"`), and similar fixed sets should
always be enums, not free strings.

**Minimize tool count.** The Speakeasy analysis of Playwright MCP found that with
26 tools, agents face "decision paralysis" — wasting tokens choosing between
overlapping options. The 80/20 rule applies: **8 core tools handle 80% of
workflows**: `navigate`, `snapshot`, `click`, `type`, `select`, `press_key`,
`wait_for`, and `handle_dialog`.

**Token cost awareness.** Each tool definition consumes input tokens. Anthropic's
internal testing showed 58 tools consume approximately 55,000 tokens. For
FrontBrowser, keeping the core tool set under 15 tools is a practical target.

### 1.3 Input Validation and Error Handling

The execution layer must validate inputs independently of schema validation:

```typescript
// Schema validates shape; execution validates semantics
if (!page) throw new ToolError('NO_PAGE', 'No active page. Navigate to a URL first.');
if (ref !== undefined && !elementMap.has(ref)) {
  throw new ToolError('STALE_REF', `Element ref ${ref} not found. Page may have changed. Take a new snapshot.`);
}
```

**Error design for LLMs:**
- Return structured errors with an error code and human-readable message
- Include recovery suggestions ("Take a new snapshot", "Try a different selector")
- Set `is_error: true` in tool results so the LLM knows to adapt
- The LLM will typically retry 2-3 times with corrections before giving up

### 1.4 Return Value Design

What you return from a tool call is what the LLM "sees" next. This is critical
for decision-making quality.

**Always include:**
- Success/failure status
- The current page URL and title (orientation context)
- A concise accessibility snapshot of the visible area (not the full page)

**For interaction tools (click, type):**
- Confirmation of what was done ("Clicked button 'Submit'")
- Any navigation or state change ("Page navigated to /dashboard")
- New snapshot of the relevant area

**For observation tools (snapshot, screenshot):**
- The structured data itself (accessibility tree, extracted text)
- Element reference map for subsequent interactions

**For navigation tools:**
- Final URL (may differ from requested URL due to redirects)
- Page load status
- Fresh snapshot

**Token budget:** Include explicit `page_state` summaries rather than full
snapshots when the action is unlikely to need immediate follow-up inspection.
The arXiv paper recommends retaining only the most recent snapshot to prevent
linear token growth.

---

## 2. Essential Browser Agent Tools

### 2.1 Complete Tool Inventory

Based on analysis of Playwright MCP (Microsoft), Browser-Use, Stagehand v3,
and the Scrapybara unified action space, here is a comprehensive tool set
organized by category. Each tool includes the recommended schema.

#### Navigation Tools

```typescript
// browser_navigate
{
  name: "browser_navigate",
  description: "Navigate the browser to a URL. Waits for the page to reach 'domcontentloaded' state. If the page redirects, the final URL is returned. Use this when the user provides a URL or when you need to go to a specific page. Returns the page title, final URL, and an accessibility snapshot of the loaded page.",
  input_schema: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "The URL to navigate to. Must be a full URL including protocol (https://)"
      }
    },
    required: ["url"]
  }
}

// browser_navigate_back
{
  name: "browser_navigate_back",
  description: "Go back to the previous page in the browser history. Equivalent to clicking the browser back button. Returns the new page URL, title, and accessibility snapshot.",
  input_schema: { type: "object", properties: {} }
}

// browser_navigate_forward
{
  name: "browser_navigate_forward",
  description: "Go forward to the next page in browser history. Only works if browser_navigate_back was previously used. Returns the new page URL, title, and accessibility snapshot.",
  input_schema: { type: "object", properties: {} }
}

// browser_reload
{
  name: "browser_reload",
  description: "Reload the current page. Use when the page content may have changed or when asked to refresh. Returns the page URL, title, and a fresh accessibility snapshot.",
  input_schema: { type: "object", properties: {} }
}
```

#### Interaction Tools

```typescript
// browser_click
{
  name: "browser_click",
  description: "Click on a web page element identified by its ref number from the accessibility snapshot. Use this for buttons, links, checkboxes, radio buttons, and any clickable element. The ref must come from the most recent snapshot — stale refs will fail. After clicking, a new accessibility snapshot is returned showing the updated page state.",
  input_schema: {
    type: "object",
    properties: {
      ref: {
        type: "integer",
        description: "The element reference number from the accessibility snapshot"
      },
      button: {
        type: "string",
        enum: ["left", "right", "middle"],
        description: "Mouse button to use. Defaults to 'left'."
      },
      double_click: {
        type: "boolean",
        description: "Whether to double-click. Defaults to false."
      },
      modifiers: {
        type: "array",
        items: { type: "string", enum: ["Alt", "Control", "Meta", "Shift"] },
        description: "Modifier keys to hold during click"
      }
    },
    required: ["ref"]
  }
}

// browser_type
{
  name: "browser_type",
  description: "Type text into an editable field identified by its ref number from the accessibility snapshot. Use this for text inputs, textareas, contenteditable elements, and search fields. The element must be focusable and editable. Set 'clear' to true to clear existing text before typing. Set 'submit' to true to press Enter after typing (useful for search forms).",
  input_schema: {
    type: "object",
    properties: {
      ref: {
        type: "integer",
        description: "The element reference number from the accessibility snapshot"
      },
      text: {
        type: "string",
        description: "The text to type into the element"
      },
      clear: {
        type: "boolean",
        description: "Clear the field before typing. Defaults to false."
      },
      submit: {
        type: "boolean",
        description: "Press Enter after typing. Defaults to false."
      }
    },
    required: ["ref", "text"]
  }
}

// browser_select_option
{
  name: "browser_select_option",
  description: "Select one or more options in a <select> dropdown element identified by its ref number. The values must match the option values or visible text in the dropdown. Returns the updated accessibility snapshot.",
  input_schema: {
    type: "object",
    properties: {
      ref: {
        type: "integer",
        description: "The element reference number from the accessibility snapshot"
      },
      values: {
        type: "array",
        items: { type: "string" },
        description: "Values or visible text of options to select"
      }
    },
    required: ["ref", "values"]
  }
}

// browser_hover
{
  name: "browser_hover",
  description: "Hover over an element to reveal hidden UI like dropdown menus, tooltips, or popover content. Returns an updated accessibility snapshot showing any newly visible elements.",
  input_schema: {
    type: "object",
    properties: {
      ref: {
        type: "integer",
        description: "The element reference number from the accessibility snapshot"
      }
    },
    required: ["ref"]
  }
}

// browser_scroll
{
  name: "browser_scroll",
  description: "Scroll the page or a specific scrollable element. Use 'down' or 'up' for vertical scrolling. Specify a ref to scroll within a specific container (e.g., a scrollable div). Returns an updated accessibility snapshot of the visible area.",
  input_schema: {
    type: "object",
    properties: {
      direction: {
        type: "string",
        enum: ["up", "down", "left", "right"],
        description: "Direction to scroll"
      },
      amount: {
        type: "integer",
        description: "Pixels to scroll. Defaults to one viewport height for vertical, one viewport width for horizontal."
      },
      ref: {
        type: "integer",
        description: "Optional ref of a scrollable container element. If omitted, scrolls the page."
      }
    },
    required: ["direction"]
  }
}

// browser_press_key
{
  name: "browser_press_key",
  description: "Press a keyboard key or key combination. Use for keyboard shortcuts (Ctrl+A, Escape, Tab, Enter), navigation, and interactions that don't target a specific element. Key names follow the Playwright key naming convention (e.g., 'Enter', 'Escape', 'ArrowDown', 'Control+a').",
  input_schema: {
    type: "object",
    properties: {
      key: {
        type: "string",
        description: "Key or combination to press (e.g., 'Enter', 'Escape', 'Control+a', 'Meta+c')"
      }
    },
    required: ["key"]
  }
}

// browser_drag
{
  name: "browser_drag",
  description: "Drag an element from one position to another. Both positions are identified by ref numbers from the accessibility snapshot. Use for drag-and-drop interfaces, sliders, and reorderable lists.",
  input_schema: {
    type: "object",
    properties: {
      start_ref: {
        type: "integer",
        description: "Ref of the element to drag"
      },
      end_ref: {
        type: "integer",
        description: "Ref of the drop target element"
      }
    },
    required: ["start_ref", "end_ref"]
  }
}
```

#### Observation Tools

```typescript
// browser_snapshot
{
  name: "browser_snapshot",
  description: "Capture an accessibility snapshot of the current page. This is the primary way to understand page content and find element refs for interaction. The snapshot returns a structured tree of all visible, interactive elements with their roles, names, and ref numbers. Always take a snapshot before interacting with elements. Prefer this over screenshots for text-based understanding.",
  input_schema: {
    type: "object",
    properties: {
      ref: {
        type: "integer",
        description: "Optional ref of a specific element to snapshot (subtree only). Omit for full page."
      }
    }
  }
}

// browser_screenshot
{
  name: "browser_screenshot",
  description: "Take a visual screenshot of the current page. Use for visual verification, capturing non-text content (charts, images, canvas), or when the accessibility snapshot doesn't provide enough context. NOTE: You cannot extract element refs from screenshots — use browser_snapshot for interactions.",
  input_schema: {
    type: "object",
    properties: {
      full_page: {
        type: "boolean",
        description: "Capture the entire scrollable page, not just the viewport. Defaults to false."
      }
    }
  }
}

// browser_get_text
{
  name: "browser_get_text",
  description: "Extract the visible text content from the current page or a specific element. Returns clean text without HTML markup. Use this when you need the textual content of a page for analysis, summarization, or to answer questions about what's displayed.",
  input_schema: {
    type: "object",
    properties: {
      ref: {
        type: "integer",
        description: "Optional ref of a specific element. Omit for full page text."
      },
      format: {
        type: "string",
        enum: ["text", "markdown", "html"],
        description: "Output format. 'markdown' preserves structure (headings, links, lists). Defaults to 'markdown'."
      }
    }
  }
}

// browser_get_page_info
{
  name: "browser_get_page_info",
  description: "Get metadata about the current page: URL, title, viewport size, and document readiness state. Use to orient yourself after navigation or to verify you're on the expected page.",
  input_schema: { type: "object", properties: {} }
}
```

#### Wait Tools

```typescript
// browser_wait_for
{
  name: "browser_wait_for",
  description: "Wait for a condition before proceeding. Use 'text' to wait for specific text to appear on the page (useful after clicking buttons that trigger loading). Use 'text_gone' to wait for text to disappear (e.g., a loading spinner). Use 'time' for a fixed delay when no better condition is available. Always prefer text-based waits over time-based waits.",
  input_schema: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "Text to wait for on the page"
      },
      text_gone: {
        type: "string",
        description: "Text to wait for disappearing from the page"
      },
      time: {
        type: "integer",
        description: "Time to wait in milliseconds (max 30000). Use as last resort."
      },
      timeout: {
        type: "integer",
        description: "Maximum time to wait in milliseconds. Defaults to 10000."
      }
    }
  }
}
```

#### Content Extraction Tools

```typescript
// browser_extract_content
{
  name: "browser_extract_content",
  description: "Extract structured content from the current page. Supports multiple formats: 'markdown' for article text with formatting preserved, 'html' for raw HTML, 'json' for structured metadata (title, author, date, content), 'links' for all hyperlinks on the page, 'atree' for the full accessibility tree. The 'scope' parameter controls extraction breadth: 'article' extracts the main content area, 'full' extracts the entire page.",
  input_schema: {
    type: "object",
    properties: {
      format: {
        type: "string",
        enum: ["markdown", "html", "json", "links", "atree"],
        description: "Output format for extracted content"
      },
      scope: {
        type: "string",
        enum: ["article", "full"],
        description: "Extraction scope. 'article' for main content, 'full' for entire page. Defaults to 'article'."
      }
    },
    required: ["format"]
  }
}

// browser_extract_structured
{
  name: "browser_extract_structured",
  description: "Extract structured data from the page matching a provided schema. The LLM analyzes the page content and returns data conforming to the JSON schema. Use for extracting product details, contact info, table data, or any structured information from unstructured web pages.",
  input_schema: {
    type: "object",
    properties: {
      instruction: {
        type: "string",
        description: "What data to extract (e.g., 'Extract all product names and prices')"
      },
      schema: {
        type: "object",
        description: "JSON Schema describing the expected output structure"
      }
    },
    required: ["instruction", "schema"]
  }
}
```

#### Session and Tab Management

```typescript
// browser_tabs
{
  name: "browser_tabs",
  description: "Manage browser tabs. Use 'list' to see all open tabs with their URLs and titles. Use 'new' to open a new tab (optionally navigating to a URL). Use 'switch' to focus a tab by its ID. Use 'close' to close a tab by its ID. The current active tab is always indicated in the list.",
  input_schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["list", "new", "switch", "close"],
        description: "Tab action to perform"
      },
      tab_id: {
        type: "string",
        description: "Tab ID for 'switch' and 'close' actions"
      },
      url: {
        type: "string",
        description: "URL for 'new' action. Opens blank tab if omitted."
      }
    },
    required: ["action"]
  }
}
```

#### Dialog Handling

```typescript
// browser_handle_dialog
{
  name: "browser_handle_dialog",
  description: "Handle a JavaScript dialog (alert, confirm, prompt, beforeunload). Must be called when a dialog is blocking the page. Use 'accept' to click OK/Yes, or 'dismiss' to click Cancel/No. For prompt dialogs, provide 'prompt_text' with the text to enter.",
  input_schema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["accept", "dismiss"],
        description: "Whether to accept or dismiss the dialog"
      },
      prompt_text: {
        type: "string",
        description: "Text to enter for prompt dialogs"
      }
    },
    required: ["action"]
  }
}
```

#### JavaScript Evaluation

```typescript
// browser_evaluate
{
  name: "browser_evaluate",
  description: "Execute JavaScript code in the browser page context. The code runs in the page's scope and can access the DOM, window object, and page-level APIs. Returns the serialized result. Use sparingly — prefer accessibility-based tools for standard interactions. Useful for reading computed styles, checking JavaScript variables, or executing page-specific APIs.",
  input_schema: {
    type: "object",
    properties: {
      code: {
        type: "string",
        description: "JavaScript code to evaluate. Must be a single expression or IIFE. Has access to document, window, etc."
      },
      ref: {
        type: "integer",
        description: "Optional element ref. If provided, the element is passed as the first argument to the function."
      }
    },
    required: ["code"]
  }
}
```

### 2.2 The 80/20 Core Set

For most browser automation tasks, these 8 tools handle 80% of workflows:

| Tool | Purpose |
|------|---------|
| `browser_navigate` | Go to URL |
| `browser_snapshot` | See the page (accessibility tree) |
| `browser_click` | Interact with elements |
| `browser_type` | Enter text |
| `browser_select_option` | Dropdowns |
| `browser_press_key` | Keyboard shortcuts and Enter |
| `browser_wait_for` | Synchronization |
| `browser_extract_content` | Read page content |

Start with these. Add tools only when the core set proves insufficient for
a specific workflow.

---

## 3. DOM Representation for LLMs

### 3.1 The Core Problem

Modern web pages contain deeply nested containers, styling hooks, decorative
elements, and verbose attributes. A complex form may take 100+ lines of raw HTML
to describe a single logical field. Raw DOM snapshots can reach **hundreds of
thousands of tokens** — far exceeding context windows and drowning signal in noise.

### 3.2 Accessibility Tree as Primary Representation

The **accessibility tree** is the most effective representation for LLM browser
agents. It is a pared-down semantic tree built by the browser for screen readers,
containing only meaningful interactive and content elements with their roles,
labels, and states.

**Why it works:**
- Compact: typically 10-100x smaller than raw DOM
- Semantic: uses role/label/state rather than CSS classes and div nesting
- Stable: accessibility names are more resistant to layout changes than CSS selectors
- Screen-reader tested: decades of accessibility standards ensure good coverage

**Example accessibility snapshot format (Playwright MCP style):**

```
- heading "Welcome to Dashboard" [level=1]
- navigation "Main Menu"
  - link "Home" [ref=1]
  - link "Settings" [ref=2]
  - link "Profile" [ref=3]
- main
  - heading "Recent Activity" [level=2]
  - list
    - listitem "Order #1234 — Shipped" [ref=4]
    - listitem "Order #1235 — Processing" [ref=5]
  - button "Load More" [ref=6]
- complementary "Sidebar"
  - textbox "Search..." [ref=7]
  - button "Search" [ref=8]
```

Each interactive element gets a **ref number** that serves as a stable identifier
for the current page state. When the page changes, refs are invalidated and a
new snapshot must be taken.

### 3.3 Element Identification Strategies

| Strategy | Pros | Cons | Used By |
|----------|------|------|---------|
| **Ref numbers** (snapshot-indexed) | Simple, unambiguous | Invalidated on page change | Playwright MCP |
| **CSS selectors** | Precise, standard | Fragile to DOM changes | Traditional automation |
| **ARIA labels** | Semantic, human-readable | Not all elements have labels | Stagehand |
| **Coordinates (x, y)** | Works for visual agents | Viewport-dependent, imprecise | Anthropic Computer Use, OpenAI CUA |
| **XPath** | Can address any node | Verbose, very fragile | Legacy frameworks |
| **Test IDs (`data-testid`)** | Stable, developer-controlled | Requires page instrumentation | Testing frameworks |

**Recommendation**: Use **ref numbers from accessibility snapshots** as the
primary strategy. This is the approach used by Playwright MCP and validated by
the "Building Browser Agents" paper. Refs are compact (a single integer), unambiguous,
and tied to the semantic structure rather than the visual layout.

Include a **versioned reference system** to detect stale refs:

```typescript
interface ElementRef {
  snapshotVersion: number;  // Incremented on each snapshot
  ref: number;              // Element index within the snapshot
}

// Tool call: click({ ref: 42 })
// Execution checks: if currentSnapshotVersion !== ref.snapshotVersion,
//   return error "Stale ref. Take a new snapshot."
```

### 3.4 DOM Downsampling: D2Snap

The D2Snap algorithm (arXiv 2508.04412) is a post-order DOM traversal that
reduces DOM size through three mechanisms:

1. **Element downsampling (parameter k)**: Container elements merge hierarchically
   based on depth ratios. Content elements convert to Markdown. Interactive
   elements remain intact.
2. **Text downsampling (parameter l)**: Uses TextRank to eliminate lowest-ranking
   sentences, preserving semantic content.
3. **Attribute downsampling (parameter m)**: Removes attributes scoring below
   semantic importance thresholds.

**Key findings:**
- Raw DOM (truncated to fit context): **38% task success rate**
- Grounded GUI screenshots: **65% success rate**
- D2Snap linearized (same token budget as screenshots): **67% success rate**
- D2Snap optimal configuration: **73% success rate** (+8% over screenshots)
- **Hierarchy is the strongest UI feature** — flattening the tree structure
  destroys LLM comprehension more than removing any other feature.

**Takeaway**: When the accessibility tree alone is insufficient (complex layouts,
non-semantic content), D2Snap-style downsampled DOM is preferable to both raw
DOM and screenshots for text-based LLMs.

### 3.5 Hybrid Approach: Accessibility + Vision

Production browser agents increasingly use a **hybrid strategy**:

1. **Primary**: Accessibility tree snapshot for planning and tool calls
2. **Supplementary**: Screenshots for non-accessible content (charts, canvas,
   images, CAPTCHAs)
3. **Fallback**: Downsampled DOM when the accessibility tree is incomplete
   (dynamic content, shadow DOM, iframes)

Stagehand v3 builds a **custom hybrid data structure** that combines DOM
and accessibility tree strengths, sending the LLM a representation that
preserves hierarchy while being "readable text without raw DOM clutter."

### 3.6 Context Budget Management

**Single snapshot retention**: Only keep the most recent page snapshot in context.
Discard previous snapshots after each action. This prevents linear token growth
in long-running sessions.

**Intelligent trimming**: Use a lightweight model to identify which regions of
the accessibility tree are relevant to the current task, then send only those
regions to the primary LLM. The "Building Browser Agents" paper reports a
**57% cost reduction** for long-running tasks using this technique.

**Caching strategy**: Order tool definitions and system prompts (static content)
before page snapshots (dynamic content) to maximize prefix caching. This achieves
approximately **89% cost reduction** for extended sessions via Anthropic's
prompt caching.

**Rolling history with summarization**: Keep the last 40-50 actions in full
detail. Older actions are compressed into summaries. Include explicit memory
fields in tool calls:

```json
{
  "name": "browser_click",
  "input": {
    "ref": 50,
    "evaluation_previous_goal": "Successfully filled the email field",
    "memory": "Login form: email filled, password empty",
    "next_goal": "Fill the password field"
  }
}
```

---

## 4. Playwright Script Generation

### 4.1 Two Approaches

**Tool-based (recommended for agents):** The LLM issues structured tool calls
(`browser_click`, `browser_type`), and the execution engine translates each call
into Playwright API calls internally. The LLM never writes Playwright code.

```
LLM -> tool_call: browser_click({ ref: 5 })
Engine -> resolves ref 5 to locator -> page.locator('[data-ref="5"]').click()
Engine -> returns result + new snapshot
```

**Script generation (power-user mode):** The LLM generates complete Playwright
scripts that run via `vm.runInContext()`. FrontBrowser already supports this
via the `/run` endpoint and `scriptRunner.ts`.

### 4.2 Script Generation: Template vs. Free-Form

**Template-based generation** constrains the LLM to fill in parameters within
pre-defined script templates:

```typescript
// Template
const template = `
  await page.goto('{{url}}');
  await page.locator('{{selector}}').fill('{{value}}');
  await page.locator('{{submit_selector}}').click();
`;

// LLM fills: url, selector, value, submit_selector
```

Pros: Safe, predictable, easy to validate. Cons: Limited flexibility.

**Free-form generation** lets the LLM write arbitrary Playwright code:

```typescript
// LLM generates:
const code = `
  await page.goto('https://example.com/login');
  await page.fill('#email', 'user@example.com');
  await page.fill('#password', 'secret');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/dashboard');
  const title = await page.title();
  console.log('Logged in:', title);
`;
```

Pros: Maximum flexibility. Cons: Security risks, harder to validate.

### 4.3 Sandboxing (Current FrontBrowser Implementation)

FrontBrowser's `scriptRunner.ts` already implements robust sandboxing:

```typescript
// 1. Code validation — block dangerous patterns
const blocked = [
  { pattern: /\bimport\s*\(/g, name: 'dynamic import' },
  { pattern: /\bprocess\b/g, name: 'process' },
  { pattern: /\brequire\s*\(/g, name: 'require()' },
  { pattern: /\bglobalThis\b/g, name: 'globalThis' },
  { pattern: /\bglobal\b/g, name: 'global' },
];

// 2. VM sandbox — restricted global scope
const sandbox = {
  page: wrappedPage,            // Wrapped Playwright page
  console: Object.freeze({...}), // Read-only console
  getContent,                    // Content extraction
  setTimeout, clearTimeout,      // Timer (capped to timeout)
  URL, JSON, Object, Array,     // Safe built-ins only
  Map, Set, Date, Math,
  RegExp, Promise,
  parseInt, parseFloat,
  // No: process, require, import, fs, net, child_process, etc.
};

const vmContext = vm.createContext(sandbox, {
  codeGeneration: { strings: false, wasm: false }, // No eval(), no WASM
});
```

### 4.4 Security Layers for Agent-Generated Code

When an LLM generates code that runs in the browser, apply **defense-in-depth**:

| Layer | Mechanism |
|-------|-----------|
| **1. Static analysis** | Block patterns: `import()`, `require()`, `process`, `eval`, `Function()`, `__proto__` |
| **2. VM sandbox** | `vm.createContext()` with allowlisted globals only |
| **3. Code generation restrictions** | `{ strings: false, wasm: false }` in VM options |
| **4. Network restrictions** | Domain allowlisting at the browser/VPN level |
| **5. Time limits** | Hard timeout per script execution |
| **6. Resource limits** | Max memory, max pages, max network requests |
| **7. Wrapped page object** | Intercept and filter Playwright API calls |
| **8. Action restrictions** | Block sensitive actions programmatically (file downloads, payment forms) |

### 4.5 Script Validation Before Execution

```typescript
function validateGeneratedScript(code: string): ValidationResult {
  // 1. Syntax check (parse without executing)
  try {
    new Function(code); // Check syntax only (in sandboxed context)
  } catch (e) {
    return { valid: false, error: `Syntax error: ${e.message}` };
  }

  // 2. Pattern blocklist
  validateCode(code); // Existing FrontBrowser validation

  // 3. AST analysis (optional, more thorough)
  const ast = parse(code, { sourceType: 'module' });
  const violations = checkAST(ast, {
    noMemberAccess: ['__proto__', 'constructor', 'prototype'],
    noGlobals: ['process', 'require', 'global', 'globalThis'],
    maxDepth: 10,          // Prevent deeply nested code
    maxStatements: 100,    // Prevent overly complex scripts
  });

  return { valid: violations.length === 0, violations };
}
```

---

## 5. MCP for Browser Tools

### 5.1 What is MCP?

The **Model Context Protocol** (MCP) is an open standard for connecting AI models
to external tools and data sources. Developed by Anthropic and adopted by
Microsoft, OpenAI, and others, MCP provides:

- A standardized way to define and expose tools (JSON-RPC over stdio or HTTP/SSE)
- Schema validation via Zod
- Transport-agnostic communication
- Client-server architecture with capability negotiation

### 5.2 Playwright MCP Server (Microsoft)

Microsoft's official Playwright MCP server provides **70+ tools** across seven
capability groups:

| Capability | Tools | Default |
|-----------|-------|---------|
| **core** (19 tools) | navigate, snapshot, click, type, hover, drag, select, fill_form, file_upload, dialog, evaluate, wait_for, resize, back, close, console, network, screenshot | Always enabled |
| **core-tabs** (1 tool) | Tab management (create/close/switch) | Always enabled |
| **core-install** (1 tool) | Browser binary installation | Always enabled |
| **vision** (3 tools) | Coordinate-based click/move/drag | Opt-in (`--caps=vision`) |
| **pdf** (1 tool) | PDF generation | Opt-in |
| **testing** (5 tools) | Element/text/value verification | Opt-in |
| **tracing** (2 tools) | Performance trace recording | Opt-in |

**Key design decisions:**
- **Accessibility-first**: Primary interaction through accessibility tree refs,
  not screenshots or coordinates
- **Structured returns**: Each tool returns a markdown report with sections for
  result, executed Playwright code, and page state
- **Progressive disclosure**: Only core tools enabled by default; advanced
  capabilities require explicit opt-in
- **Stateful refs**: Element refs are tied to the most recent snapshot

### 5.3 Building an MCP Server for FrontBrowser

FrontBrowser is uniquely positioned to offer an MCP server because it already
has the multi-tenant CDP proxy, session management, and content extraction
infrastructure. An MCP server would expose FrontBrowser's capabilities to any
MCP-compatible AI client (Claude Desktop, Cursor, VS Code Copilot, etc.).

**Architecture:**

```
                MCP Client                FrontBrowser MCP Server
              (Claude Desktop,     ──────>  (TypeScript process)
               Cursor, etc.)                      │
                                                  │ Internal HTTP/WS
                                                  ▼
                                         FrontBrowser CDP Proxy
                                          (port 3000/9941)
                                                  │
                                                  ▼
                                         Per-Tenant Brave Browser
                                          (CDP over WebSocket)
```

**Implementation skeleton:**

```typescript
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { chromium } from "playwright-core";

const server = new McpServer({
  name: "frontbrowser",
  version: "3.0.0",
});

// State: per-session browser connection
let browser: Browser | null = null;
let page: Page | null = null;

// Connect to FrontBrowser CDP
async function ensureConnection(apiKey: string, session?: string) {
  if (!browser) {
    const wsUrl = `ws://localhost:9941?apiKey=${apiKey}&session=${session || 'default'}`;
    browser = await chromium.connectOverCDP(wsUrl);
    page = browser.contexts()[0]?.pages()[0] || await browser.contexts()[0].newPage();
  }
  return { browser, page: page! };
}

// Navigation tool
server.tool(
  "browser_navigate",
  {
    url: z.string().url().describe("The URL to navigate to"),
  },
  async ({ url }) => {
    const { page } = await ensureConnection(API_KEY);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const snapshot = await getAccessibilitySnapshot(page);
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          url: page.url(),
          title: await page.title(),
          snapshot,
        })
      }]
    };
  }
);

// Click tool
server.tool(
  "browser_click",
  {
    ref: z.number().int().describe("Element ref from accessibility snapshot"),
    button: z.enum(["left", "right", "middle"]).optional(),
  },
  async ({ ref, button }) => {
    const { page } = await ensureConnection(API_KEY);
    const element = resolveRef(ref);
    await element.click({ button: button || "left" });
    const snapshot = await getAccessibilitySnapshot(page);
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          action: `Clicked element ref=${ref}`,
          url: page.url(),
          title: await page.title(),
          snapshot,
        })
      }]
    };
  }
);

// Type tool
server.tool(
  "browser_type",
  {
    ref: z.number().int().describe("Element ref from accessibility snapshot"),
    text: z.string().describe("Text to type"),
    clear: z.boolean().optional().describe("Clear field before typing"),
    submit: z.boolean().optional().describe("Press Enter after typing"),
  },
  async ({ ref, text, clear, submit }) => {
    const { page } = await ensureConnection(API_KEY);
    const element = resolveRef(ref);
    if (clear) await element.fill("");
    await element.fill(text);
    if (submit) await element.press("Enter");
    const snapshot = await getAccessibilitySnapshot(page);
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          action: `Typed "${text}" into ref=${ref}`,
          url: page.url(),
          title: await page.title(),
          snapshot,
        })
      }]
    };
  }
);

// Content extraction tool
server.tool(
  "browser_extract_content",
  {
    format: z.enum(["markdown", "html", "json", "links", "atree"])
      .describe("Output format"),
    scope: z.enum(["article", "full"]).optional()
      .describe("Extraction scope"),
  },
  async ({ format, scope }) => {
    const { page } = await ensureConnection(API_KEY);
    // Leverage existing FrontBrowser contentExtractor
    const result = await extractContent(page, { format, scope: scope || "article" });
    return {
      content: [{
        type: "text",
        text: typeof result === "string" ? result : JSON.stringify(result, null, 2),
      }]
    };
  }
);

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
main();
```

### 5.4 MCP vs. Direct Tool Calling

| Aspect | MCP Server | Direct Tool Calling |
|--------|-----------|-------------------|
| **Client compatibility** | Any MCP client (Claude Desktop, Cursor, VS Code, etc.) | Single integration per provider |
| **Transport** | stdio, HTTP/SSE (standardized) | Provider-specific API |
| **Schema format** | Zod (server-side validation) | JSON Schema (LLM-validated) |
| **State management** | Server manages browser state | Application manages state |
| **Multi-provider** | One server, many clients | Separate adapters per provider |
| **Latency** | Extra hop through MCP transport | Direct function calls |
| **Debugging** | MCP Inspector tool available | Custom logging needed |
| **Best for** | IDE integrations, external clients | Embedded agent within FrontBrowser |

**Recommendation**: Build **both**. Use direct tool calling for the embedded
agent within FrontBrowser (lower latency, tighter integration). Expose an MCP
server as an additional interface for external AI clients. The tool definitions
can be shared between both — the MCP server wraps the same underlying functions.

---

## 6. TypeScript Tool Definition Examples

### 6.1 Anthropic Tool Use Format

```typescript
import Anthropic from "@anthropic-ai/sdk";

const anthropic = new Anthropic();

const browserTools: Anthropic.Tool[] = [
  {
    name: "browser_navigate",
    description:
      "Navigate the browser to a URL. Waits for the page to reach " +
      "'domcontentloaded' state. Returns the final URL (after any redirects), " +
      "page title, and an accessibility snapshot of the loaded page. Use this " +
      "when you need to go to a specific URL or when the user provides a link.",
    input_schema: {
      type: "object" as const,
      properties: {
        url: {
          type: "string",
          description: "Full URL including protocol (e.g., https://example.com)",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_click",
    description:
      "Click on a web page element identified by its ref number from the " +
      "most recent accessibility snapshot. Returns the updated page state " +
      "including a new accessibility snapshot. The ref must come from the " +
      "latest snapshot — stale refs will produce an error. Use this for " +
      "buttons, links, checkboxes, and any clickable element.",
    input_schema: {
      type: "object" as const,
      properties: {
        ref: {
          type: "integer",
          description: "Element reference number from the accessibility snapshot",
        },
        button: {
          type: "string",
          enum: ["left", "right", "middle"],
          description: "Mouse button. Defaults to 'left'.",
        },
      },
      required: ["ref"],
    },
  },
  {
    name: "browser_type",
    description:
      "Type text into an editable field identified by its ref number. " +
      "The element must be focusable and editable (input, textarea, " +
      "contenteditable). Set 'clear' to true to replace existing text. " +
      "Set 'submit' to true to press Enter after typing.",
    input_schema: {
      type: "object" as const,
      properties: {
        ref: {
          type: "integer",
          description: "Element reference number from the accessibility snapshot",
        },
        text: {
          type: "string",
          description: "Text to type into the element",
        },
        clear: {
          type: "boolean",
          description: "Clear existing text before typing. Defaults to false.",
        },
        submit: {
          type: "boolean",
          description: "Press Enter after typing. Defaults to false.",
        },
      },
      required: ["ref", "text"],
    },
  },
  {
    name: "browser_snapshot",
    description:
      "Capture an accessibility snapshot of the current page. This is the " +
      "primary way to understand page content and find element refs for " +
      "interaction. Returns a structured tree of visible, interactive " +
      "elements with their roles, names, and ref numbers. Always take a " +
      "snapshot before interacting with unfamiliar page elements.",
    input_schema: {
      type: "object" as const,
      properties: {},
    },
  },
];

// Usage in a tool call loop
const response = await anthropic.messages.create({
  model: "claude-opus-4-6",
  max_tokens: 4096,
  tools: browserTools,
  messages: [{ role: "user", content: "Go to example.com and click the 'More information' link" }],
});
```

### 6.2 OpenAI Function Calling Format

```typescript
import OpenAI from "openai";

const openai = new OpenAI();

const browserFunctions: OpenAI.Chat.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "browser_navigate",
      description:
        "Navigate the browser to a URL. Waits for domcontentloaded. " +
        "Returns final URL, page title, and accessibility snapshot.",
      parameters: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Full URL including protocol",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: "function",
    function: {
      name: "browser_click",
      description:
        "Click on a page element by its ref number from the accessibility snapshot.",
      parameters: {
        type: "object",
        properties: {
          ref: {
            type: "integer",
            description: "Element ref from accessibility snapshot",
          },
          button: {
            type: ["string", "null"],
            enum: ["left", "right", "middle", null],
            description: "Mouse button. Defaults to 'left'.",
          },
        },
        required: ["ref", "button"],
        additionalProperties: false,
      },
      strict: true,
    },
  },
  {
    type: "function",
    function: {
      name: "browser_type",
      description:
        "Type text into an editable element by its ref number.",
      parameters: {
        type: "object",
        properties: {
          ref: {
            type: "integer",
            description: "Element ref from accessibility snapshot",
          },
          text: {
            type: "string",
            description: "Text to type",
          },
          clear: {
            type: ["boolean", "null"],
            description: "Clear existing text first. Defaults to false.",
          },
          submit: {
            type: ["boolean", "null"],
            description: "Press Enter after typing. Defaults to false.",
          },
        },
        required: ["ref", "text", "clear", "submit"],
        additionalProperties: false,
      },
      strict: true,
    },
  },
];

// Usage
const response = await openai.chat.completions.create({
  model: "gpt-4o",
  tools: browserFunctions,
  messages: [{ role: "user", content: "Navigate to example.com" }],
});
```

### 6.3 Vercel AI SDK Format (Provider-Agnostic)

```typescript
import { tool, generateText } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { openai } from "@ai-sdk/openai";
import { z } from "zod";

// Define tools once — works with any provider
const browserNavigate = tool({
  description:
    "Navigate the browser to a URL. Waits for domcontentloaded. " +
    "Returns final URL, page title, and accessibility snapshot.",
  inputSchema: z.object({
    url: z.string().url().describe("Full URL including protocol"),
  }),
  execute: async ({ url }) => {
    const page = await getActivePage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    return {
      url: page.url(),
      title: await page.title(),
      snapshot: await getAccessibilitySnapshot(page),
    };
  },
});

const browserClick = tool({
  description:
    "Click on a page element by its ref number from the accessibility snapshot. " +
    "Returns updated page state with a new snapshot.",
  inputSchema: z.object({
    ref: z.number().int().describe("Element ref from accessibility snapshot"),
    button: z.enum(["left", "right", "middle"]).optional()
      .describe("Mouse button. Defaults to 'left'."),
  }),
  execute: async ({ ref, button }) => {
    const page = await getActivePage();
    const element = resolveRef(ref);
    await element.click({ button: button || "left" });
    return {
      action: `Clicked element ref=${ref}`,
      url: page.url(),
      title: await page.title(),
      snapshot: await getAccessibilitySnapshot(page),
    };
  },
});

const browserType = tool({
  description:
    "Type text into an editable element by its ref number. " +
    "Set clear=true to replace existing text, submit=true to press Enter.",
  inputSchema: z.object({
    ref: z.number().int().describe("Element ref from accessibility snapshot"),
    text: z.string().describe("Text to type"),
    clear: z.boolean().optional().describe("Clear existing text first"),
    submit: z.boolean().optional().describe("Press Enter after typing"),
  }),
  execute: async ({ ref, text, clear, submit }) => {
    const page = await getActivePage();
    const element = resolveRef(ref);
    if (clear) await element.fill("");
    await element.fill(text);
    if (submit) await element.press("Enter");
    return {
      action: `Typed "${text}" into ref=${ref}`,
      url: page.url(),
      title: await page.title(),
      snapshot: await getAccessibilitySnapshot(page),
    };
  },
});

const browserSnapshot = tool({
  description:
    "Capture accessibility snapshot of the current page. Returns a structured " +
    "tree of visible elements with roles, names, and ref numbers.",
  inputSchema: z.object({}),
  execute: async () => {
    const page = await getActivePage();
    return {
      url: page.url(),
      title: await page.title(),
      snapshot: await getAccessibilitySnapshot(page),
    };
  },
});

const browserExtractContent = tool({
  description:
    "Extract content from the current page in the specified format. " +
    "'markdown' for article text, 'html' for raw HTML, 'links' for all links.",
  inputSchema: z.object({
    format: z.enum(["markdown", "html", "json", "links", "atree"])
      .describe("Output format"),
    scope: z.enum(["article", "full"]).optional()
      .describe("article = main content, full = entire page"),
  }),
  execute: async ({ format, scope }) => {
    const page = await getActivePage();
    return await extractContent(page, { format, scope: scope || "article" });
  },
});

const browserWaitFor = tool({
  description:
    "Wait for a condition: text to appear, text to disappear, or fixed time.",
  inputSchema: z.object({
    text: z.string().optional().describe("Wait for this text to appear"),
    text_gone: z.string().optional().describe("Wait for this text to disappear"),
    time: z.number().int().optional().describe("Wait for milliseconds (max 30000)"),
  }),
  execute: async ({ text, text_gone, time }) => {
    const page = await getActivePage();
    if (text) await page.waitForSelector(`text=${text}`, { timeout: 10000 });
    if (text_gone) await page.waitForSelector(`text=${text_gone}`, { state: "hidden", timeout: 10000 });
    if (time) await page.waitForTimeout(Math.min(time, 30000));
    return { status: "ok", url: page.url() };
  },
});

// All tools in one object — pass to any provider
const tools = {
  browser_navigate: browserNavigate,
  browser_click: browserClick,
  browser_type: browserType,
  browser_snapshot: browserSnapshot,
  browser_extract_content: browserExtractContent,
  browser_wait_for: browserWaitFor,
};

// Use with Anthropic
const anthropicResult = await generateText({
  model: anthropic("claude-opus-4-6"),
  tools,
  maxSteps: 20,
  messages: [{ role: "user", content: "Go to news.ycombinator.com and get the top 5 stories" }],
});

// Use with OpenAI — same tools, zero changes
const openaiResult = await generateText({
  model: openai("gpt-4o"),
  tools,
  maxSteps: 20,
  messages: [{ role: "user", content: "Go to news.ycombinator.com and get the top 5 stories" }],
});
```

### 6.4 Anthropic Tool Runner (Beta) with Zod

```typescript
import { Anthropic } from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

const anthropic = new Anthropic();

const navigateTool = betaZodTool({
  name: "browser_navigate",
  description: "Navigate to a URL. Returns page title, URL, and accessibility snapshot.",
  inputSchema: z.object({
    url: z.string().url().describe("URL to navigate to"),
  }),
  run: async ({ url }) => {
    const page = await getActivePage();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    return JSON.stringify({
      url: page.url(),
      title: await page.title(),
      snapshot: await getAccessibilitySnapshot(page),
    });
  },
});

const clickTool = betaZodTool({
  name: "browser_click",
  description: "Click an element by ref number from the accessibility snapshot.",
  inputSchema: z.object({
    ref: z.number().int().describe("Element ref number"),
    button: z.enum(["left", "right", "middle"]).default("left"),
  }),
  run: async ({ ref, button }) => {
    const element = resolveRef(ref);
    await element.click({ button });
    const page = await getActivePage();
    return JSON.stringify({
      action: `Clicked ref=${ref}`,
      url: page.url(),
      snapshot: await getAccessibilitySnapshot(page),
    });
  },
});

// Auto-looping tool runner
const runner = anthropic.beta.messages.toolRunner({
  model: "claude-opus-4-6",
  max_tokens: 4096,
  tools: [navigateTool, clickTool],
  messages: [{ role: "user", content: "Go to example.com and click 'More information'" }],
});

const finalMessage = await runner;
console.log(finalMessage.content[0].text);
```

### 6.5 Making Tools Provider-Agnostic

The key to provider-agnostic tools is **separating definition from execution format**.

```typescript
// Core tool definition — provider-independent
interface BrowserToolDef {
  name: string;
  description: string;
  parameters: z.ZodType<any>;
  execute: (input: any, context: BrowserContext) => Promise<ToolResult>;
}

interface ToolResult {
  success: boolean;
  data: any;
  error?: string;
  pageState?: {
    url: string;
    title: string;
    snapshot?: string;
  };
}

interface BrowserContext {
  page: Page;
  resolveRef: (ref: number) => Locator;
  getSnapshot: () => Promise<string>;
}

// Define once
const navigateDef: BrowserToolDef = {
  name: "browser_navigate",
  description: "Navigate to a URL...",
  parameters: z.object({ url: z.string().url() }),
  execute: async ({ url }, ctx) => {
    await ctx.page.goto(url, { waitUntil: "domcontentloaded" });
    return {
      success: true,
      data: { url: ctx.page.url(), title: await ctx.page.title() },
      pageState: {
        url: ctx.page.url(),
        title: await ctx.page.title(),
        snapshot: await ctx.getSnapshot(),
      },
    };
  },
};

// Adapter: convert to Anthropic format
function toAnthropicTool(def: BrowserToolDef): Anthropic.Tool {
  return {
    name: def.name,
    description: def.description,
    input_schema: zodToJsonSchema(def.parameters),
  };
}

// Adapter: convert to OpenAI format
function toOpenAITool(def: BrowserToolDef): OpenAI.Chat.ChatCompletionTool {
  return {
    type: "function",
    function: {
      name: def.name,
      description: def.description,
      parameters: {
        ...zodToJsonSchema(def.parameters),
        additionalProperties: false,
      },
      strict: true,
    },
  };
}

// Adapter: convert to Vercel AI SDK format
function toVercelTool(def: BrowserToolDef, ctx: BrowserContext) {
  return tool({
    description: def.description,
    inputSchema: def.parameters,
    execute: (input: any) => def.execute(input, ctx),
  });
}

// Adapter: convert to MCP server tool
function registerMcpTool(server: McpServer, def: BrowserToolDef, ctx: BrowserContext) {
  server.tool(
    def.name,
    zodToMcpParams(def.parameters),
    async (input: any) => {
      const result = await def.execute(input, ctx);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }
  );
}
```

---

## 7. Recommendations for FrontBrowser

### 7.1 Implementation Roadmap

**Phase 1 — Core Tool Layer (Internal Agent)**

Build the tool execution engine within FrontBrowser:

1. Implement accessibility snapshot capture using Playwright's
   `page.accessibility.snapshot()` with ref numbering
2. Build ref resolution system (versioned refs to detect stale references)
3. Implement the 8 core tools: `navigate`, `snapshot`, `click`, `type`,
   `select`, `press_key`, `wait_for`, `extract_content`
4. Build the tool call loop using the Vercel AI SDK for provider-agnostic
   execution
5. Integrate with existing `sessionManager.ts` for per-tenant browser state

**Phase 2 — Enhanced Tools**

6. Add composite tools: `fill_form`, `bulk_actions`
7. Add `browser_tabs` for multi-tab workflows
8. Add `browser_screenshot` for vision-supplemented agents
9. Add `browser_evaluate` for JavaScript execution

**Phase 3 — MCP Server**

10. Wrap the tool layer as an MCP server using `@modelcontextprotocol/sdk`
11. Support stdio and HTTP/SSE transports
12. Authenticate via FrontBrowser API keys
13. Publish as `@frontbrowser/mcp`

### 7.2 Architecture Fit

FrontBrowser already has the key infrastructure:

| Existing Component | Agent Role |
|-------------------|------------|
| `cdpProxy.ts` | Authenticates and routes agent requests per tenant |
| `sessionManager.ts` | Provides per-tenant `BrowserContext` for tool execution |
| `contentExtractor.ts` | Powers `browser_extract_content` tool directly |
| `scriptRunner.ts` | Powers `browser_evaluate` / free-form script tool |
| `pageWrapper.ts` | Provides the sandboxed page object for tool execution |
| `vpnManager.ts` | VPN isolation per tenant (transparent to tools) |

The agent tool layer sits **between** the LLM and the existing services:

```
User (natural language)
       │
       ▼
LLM (Claude/GPT/etc.)
       │  tool_call: browser_click({ ref: 5 })
       ▼
Tool Execution Engine (new)
       │  resolves ref → locator
       │  calls page.click()
       ▼
FrontBrowser Services (existing)
  sessionManager → cdpProxy → Per-Tenant Browser
```

### 7.3 Key Design Decisions

1. **Accessibility-first, vision-supplemented**: Use the accessibility tree as
   the primary DOM representation. Add screenshot support as an optional
   capability for visual tasks.

2. **Ref-based element identification**: Assign integer refs in each snapshot.
   Version the refs. Reject stale refs with recovery instructions.

3. **Provider-agnostic tool definitions**: Define tools once using Zod schemas.
   Generate Anthropic, OpenAI, and MCP formats via adapters.

4. **Progressive tool disclosure**: Start with 8 core tools. Expose advanced
   tools via capability flags (matching Playwright MCP's `--caps` pattern).

5. **Structured returns**: Every tool returns `{ success, data, pageState }`.
   Page state includes URL, title, and compact snapshot. This gives the LLM
   orientation context at every step.

6. **Leverage existing sandbox**: FrontBrowser's `scriptRunner.ts` already
   provides a battle-tested VM sandbox. Use it for the `browser_evaluate` tool.

7. **Bulk actions for forms**: Support batched atomic actions to reduce latency
   on form-heavy workflows (74% fewer tool calls per the research).

8. **Single snapshot retention**: Only keep the most recent snapshot in the
   conversation context. Discard older snapshots to prevent token bloat.

---

## References

### Papers and Research

- "Building Browser Agents: Architecture, Security, and Practical Solutions"
  (arXiv 2511.19477) — [arxiv.org](https://arxiv.org/html/2511.19477v1)
- "Beyond Pixels: Exploring DOM Downsampling for LLM-Based Web Agents"
  (arXiv 2508.04412) — [arxiv.org](https://arxiv.org/html/2508.04412v1)

### Tools and Frameworks

- Playwright MCP Server (Microsoft) — [github.com/microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp)
- Stagehand v3 (Browserbase) — [github.com/browserbase/stagehand](https://github.com/browserbase/stagehand)
- Browser-Use — [github.com/browser-use/browser-use](https://github.com/browser-use/browser-use)
- MCP TypeScript SDK — [github.com/modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk)
- Scrapybara Unified Action Space — [scrapybara.com/blog/unified-action-space](https://scrapybara.com/blog/unified-action-space)

### Provider Documentation

- Anthropic Tool Use — [platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use)
- Anthropic Advanced Tool Use — [anthropic.com/engineering/advanced-tool-use](https://www.anthropic.com/engineering/advanced-tool-use)
- OpenAI Function Calling — [platform.openai.com/docs/guides/function-calling](https://platform.openai.com/docs/guides/function-calling)
- Vercel AI SDK Tools — [ai-sdk.dev/docs/foundations/tools](https://ai-sdk.dev/docs/foundations/tools)

### Analysis

- "Why less is more: The Playwright proliferation problem with MCP" — [speakeasy.com](https://www.speakeasy.com/blog/playwright-tool-proliferation)
- "Tool Calling Explained: The Core of AI Agents" — [composio.dev](https://composio.dev/blog/ai-agent-tool-calling-guide)
- "11 Best AI Browser Agents in 2026" — [firecrawl.dev](https://www.firecrawl.dev/blog/best-browser-agents)
- "How to Build a Custom MCP Server with TypeScript" — [freecodecamp.org](https://www.freecodecamp.org/news/how-to-build-a-custom-mcp-server-with-typescript-a-handbook-for-developers/)
