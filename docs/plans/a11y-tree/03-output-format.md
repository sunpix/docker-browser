# LLM-Optimized A11y Tree — Output Format

> The serialization format that the LLM actually sees. Optimized for
> token efficiency, readability, and actionability.

---

## Format Design Goals

1. **Human-readable** — An engineer should be able to read it cold
2. **LLM-parseable** — Unambiguous structure, consistent syntax
3. **Token-efficient** — Minimum tokens for maximum information
4. **Action-ready** — Interactive elements have refs the LLM can use immediately
5. **Hierarchical** — Indentation preserves parent-child relationships

---

## Output Format

### YAML-like Indented Text (Playwright MCP Style)

Based on research, the Playwright MCP YAML-like format is the most
LLM-friendly serialization — better than JSON, better than our current
bracket format. It is also what existing browser agents already train on.

### Current Format (v1)

```
[navigation]
  [link e1] "Home" → /
  [link e2] "Products" → /products
[main]
  [heading] "Welcome"
  [text] "Find the best deals on electronics"
  [button e3] "Shop Now"
  [textbox e4] value="search term"
```

### New Format (v2)

```
- navigation "Main Menu":
  - link "Home" [e1] → /
  - link "Products" [e2] → /products
  - link "Cart (3)" [e3] → /cart
- main:
  - heading "Welcome" [level=1]
  - text: Find the best deals on electronics
  - region "Search":
    - searchbox "Search products" [e4] placeholder="Type to search..." (focused)
    - button "Go" [e5]
  - list "Featured Products":
    - listitem:
      - link "MacBook Pro" [e6] → /products/macbook
      - text: $2,499 — 16" M3 Pro, 18GB RAM
      - button "Add to Cart" [e7]
    - listitem:
      - link "iPhone 15" [e8] → /products/iphone
      - text: $999 — 128GB, 5G
      - button "Add to Cart" [e9]
  - clickable "Load More Results" [e10]
- contentinfo:
  - link "Privacy" [e11] → /privacy
  - link "Terms" [e12] → /terms
```

### Format Rules

| Element | Syntax | Example |
|---------|--------|---------|
| **Role** | `- role` | `- button`, `- link`, `- heading` |
| **Name** | `"name"` after role | `- button "Submit"` |
| **Ref** | `[eN]` after name | `- button "Submit" [e5]` |
| **URL** | `→ url` after ref | `- link "Home" [e1] → /` |
| **Value** | `value="..."` | `- textbox [e3] value="hello"` |
| **States** | `(state1, state2)` at end | `- checkbox [e4] (checked, disabled)` |
| **Level** | `[level=N]` for headings | `- heading "Title" [level=2]` |
| **Placeholder** | `placeholder="..."` | `- searchbox [e5] placeholder="Search..."` |
| **Type** | `type=X` for inputs | `- textbox [e6] type=email` |
| **Description** | `desc="..."` when different from name | `- button "X" [e7] desc="Close dialog"` |
| **Text content** | `- text: content` | `- text: $29.99 — In stock` |
| **Children** | 2-space indentation | (see examples) |
| **Container with name** | `role "name":` with colon | `- navigation "Main":` |
| **Container without name** | `role:` with colon | `- main:` |

### Key Differences from v1

| Change | Why |
|--------|-----|
| `- ` prefix instead of `[ ]` wrapping | Matches YAML/Playwright convention, LLMs already trained on this |
| Ref after name `[eN]` not before | Name is more important for understanding, ref is for action |
| Heading levels | `[level=2]` — essential for page structure comprehension |
| Placeholder text | Tells LLM what to type in inputs |
| `clickable` role | For DOM-detected interactive elements without ARIA role |
| `→` for URLs | Visually distinct, compact |
| `text:` for content | Colon syntax distinguishes content from element names |
| Container colon | `region "Search":` with colon signals children follow |

---

## Output Sections

The full output has three sections:

### Section 1: Metadata Header

```
# Page Title
# https://example.com/products
# viewport: 1920x1080 | scroll: 0,2400 | snapshot: v3
```

- Page title and URL (same as current)
- Viewport size, scroll position, and snapshot version (new)
- Snapshot version enables stale ref detection

### Section 2: Alerts/Live Regions (if any)

```
! [alert] Your session expires in 5 minutes
! [status] Loading complete — 24 results found
```

- Prefixed with `!` for visual distinction
- Shown before the page tree so the LLM sees them first
- Only present when live regions are active

### Section 3: Page Tree

The main tree output as described above.

---

## Complete Example: Job Listing Page

```
# Senior Developer Vacancies — TechJobs
# https://techjobs.example.com/search?q=senior+developer
# viewport: 1920x1080 | scroll: 0,0 | snapshot: v1

- banner:
  - link "TechJobs" [e1] → /
  - navigation "Main":
    - link "Find Jobs" [e2] → /search
    - link "Companies" [e3] → /companies
    - link "Salary Guide" [e4] → /salary
  - searchbox "Job title or keyword" [e5] value="senior developer" placeholder="Search jobs..."
  - button "Search" [e6]
  - link "Sign In" [e7] → /login
- main:
  - heading "Senior Developer Jobs" [level=1]
  - text: 142 jobs found
  - region "Filters":
    - combobox "Location" [e8] value="Amsterdam"
      - option "Amsterdam" (selected)
      - option "Rotterdam"
      - option "Utrecht"
      - option "Remote"
    - combobox "Experience" [e9] value="Senior"
    - checkbox "Remote only" [e10]
    - button "Apply Filters" [e11]
  - list "Job Results":
    - listitem:
      - link "Senior Full-Stack Developer" [e12] → /job/12345
      - text: Acme Corp — Amsterdam — $95k-120k
      - text: React, Node.js, PostgreSQL — Posted 2 days ago
    - listitem:
      - link "Lead Backend Engineer" [e13] → /job/12346
      - text: TechStartup B.V. — Remote — $110k-140k
      - text: Go, Kubernetes, AWS — Posted 1 week ago
    - listitem:
      - link "Senior Platform Engineer" [e14] → /job/12347
      - text: BigCorp — Rotterdam — $100k-130k
      - text: Python, Terraform, GCP — Posted 3 days ago
  - navigation "Pagination":
    - text: Page 1 of 15
    - button "Next Page" [e15]
    - link "Page 2" [e16] → /search?q=senior+developer&page=2
    - link "Page 3" [e17] → /search?q=senior+developer&page=3
- contentinfo:
  - link "About" [e18] → /about
  - link "Privacy" [e19] → /privacy
  - link "Contact" [e20] → /contact
```

**Token count**: ~350 tokens for 20 interactive elements + full page structure.
Compare to raw HTML of the same page: ~15,000-50,000 tokens.

---

## Mode Variations

### `interactive` Mode

Only interactive elements + minimal context (headings for orientation):

```
# Senior Developer Vacancies — TechJobs
# https://techjobs.example.com/search?q=senior+developer
# viewport: 1920x1080 | scroll: 0,0 | snapshot: v1 | mode: interactive

- heading "Senior Developer Jobs" [level=1]
- searchbox "Job title or keyword" [e5] value="senior developer"
- button "Search" [e6]
- combobox "Location" [e8] value="Amsterdam"
- combobox "Experience" [e9] value="Senior"
- checkbox "Remote only" [e10]
- button "Apply Filters" [e11]
- link "Senior Full-Stack Developer" [e12] → /job/12345
- link "Lead Backend Engineer" [e13] → /job/12346
- link "Senior Platform Engineer" [e14] → /job/12347
- button "Next Page" [e15]
```

~120 tokens. Ultra-compact. Best for "what can I click?" queries.

Note: In interactive mode, the tree is **flat** — no indentation hierarchy.
This is intentional: the LLM just needs to know what's actionable.

### `viewport` Mode (Default)

Full semantic tree, but only elements visible in the current viewport.
Elements scrolled out of view are omitted. The output includes a scroll hint:

```
# ... (header)
# viewport: 1920x1080 | scroll: 0,0 | snapshot: v1 | showing: top of page

... (tree of visible elements)

--- scrollable: 2400px below ---
```

### `full` Mode

Complete page tree including all elements (same as current behavior).
Subject to `maxChars` trimming.

---

## Size Control

### Intelligent Trimming

When the output exceeds `maxChars` (default 50,000 chars / ~12,500 tokens):

1. **Remove text content first** — `- text:` lines are informational, not actionable
2. **Collapse deeply nested regions** — Replace subtree with `... (N children)`
3. **Shorten URLs** — Truncate long URLs: `→ /very/long/path/to/...`
4. **Remove non-interactive landmarks** — Keep `main`, `navigation`; drop `complementary`, `contentinfo`
5. **Last resort** — Truncate with `--- truncated (M more elements) ---`

Each step only triggers if the previous step didn't bring the size under budget.

```typescript
function trimToSize(lines: string[], maxChars: number): { lines: string[]; truncated: boolean } {
  let total = lines.join('\n').length;
  if (total <= maxChars) return { lines, truncated: false };

  // Step 1: Remove text-only lines (keep interactive)
  let filtered = lines.filter(l => !l.trimStart().startsWith('- text:'));
  total = filtered.join('\n').length;
  if (total <= maxChars) return { lines: filtered, truncated: true };

  // Step 2-5: progressive reduction
  // ... (see implementation plan)
}
```

---

## Comparison: v1 vs v2

| Aspect | v1 (Current) | v2 (New) |
|--------|-------------|----------|
| Format | `[role ref] "name"` | `- role "name" [ref]` |
| Heading levels | No | `[level=N]` |
| Placeholders | No | `placeholder="..."` |
| Input types | No | `type=email` |
| Clickability detection | No | `clickable` role for DOM-detected |
| Text context | All `StaticText` > 2 chars | Contextual `- text:` near interactive |
| URLs | Full URLs always | Relative for same-origin |
| Viewport awareness | No | Default mode |
| Size control | None (unbounded) | maxChars with intelligent trim |
| Stale ref detection | No | Snapshot version in header |
| Live regions | No | `!` prefix at top |
| LLM familiarity | Custom format | Matches Playwright MCP convention |
