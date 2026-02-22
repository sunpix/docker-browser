# LLM-Optimized A11y Tree — Content Selectors: The Two-Container Pattern

> The scraping problem reduces to finding **two containers**: the link
> container on the index page, and the content container on each detail page.
> Everything else is `llm.extract()`.

**Date**: 2026-02-22
**Status**: Plan

---

## The Real Scraping Pattern

Every index→detail scraper follows the same flow:

```
INDEX PAGE                              DETAIL PAGE (×N)
──────────                              ─────────────────

┌─────────────────────────┐             ┌──────────────────────────────┐
│  Find the container     │             │  Find the container          │
│  that holds all the     │  for each   │  that holds the vacancy /    │
│  links to detail pages  │ ─────────>  │  product / article text      │
│                         │   link      │                              │
│  → extract link URLs    │             │  → llm.extract(innerText)    │
└─────────────────────────┘             └──────────────────────────────┘

         ↓                                         ↓

  ["/job/123",                            { title: "Senior Dev",
   "/job/456",                              company: "Acme",
   "/job/789"]                              location: "Amsterdam",
                                            salary: "$95k",
                                            requirements: [...] }
```

That's it. **Two durable selectors per scraper.** Not one per field, not one
per `<span>`. Just:

1. **Link container** — the parent element that holds all the vacancy/product links
2. **Content container** — the main element on each detail page that holds the text

The LLM handles everything else: parsing "Amsterdam, NL" as a location,
interpreting "$95k - $120k" as a salary range, deciding what's a requirement
vs. a nice-to-have. That's what LLMs are good at. Selectors are not.

---

## Why This Works

| Concern | Selector's job | LLM's job |
|---------|---------------|-----------|
| Find the right page region | Yes | No |
| Navigate between pages | Yes | No |
| Understand what "$95k" means | No | Yes |
| Handle missing fields | No | Yes (returns null) |
| Survive text changes | No | Yes |
| Survive layout changes | Mostly (if container is semantic) | N/A |
| Work across different sites | No (site-specific) | Yes (language understanding) |

**The selector finds WHERE. The LLM understands WHAT.**

Individual field selectors (`.price-now`, `span:nth-child(3)`) are brittle
and unnecessary. When you have `llm.extract()`, you just need to find the
right blob of text.

---

## The Hard Part: Finding the Containers

### Container 1: The Link Container (Index Page)

The index page has many links — navigation, footer, social, ads — but only
some point to detail pages. The link container is the parent element that
holds the **relevant** links.

#### How the Enriched A11y Tree Helps

The enriched tree shows structure:

```
- banner:
  - link "Home" [e1] → /
  - link "About" [e2] → /about
- main:
  - heading "Senior Developer Jobs" [level=1]
  - list "Job Results":                            ← THIS IS THE LINK CONTAINER
    - listitem:
      - link "Senior Full-Stack Developer" [e12] → /job/12345
      - text: Acme Corp — Amsterdam — $95k
    - listitem:
      - link "Lead Backend Engineer" [e13] → /job/12346
      - text: TechStartup — Remote — $110k
    - listitem:
      - link "Senior Platform Engineer" [e14] → /job/12347
      - text: BigCorp — Rotterdam — $100k
  - navigation "Pagination":
    - link "Page 2" [e15] → /search?page=2
- contentinfo:
  - link "Privacy" [e16] → /privacy
```

**Detection signals** (from the enriched tree, no LLM needed):

| Signal | How to detect | Weight |
|--------|--------------|--------|
| **URL pattern** | 3+ links with same path structure (`/job/*`) | Strongest |
| **Repeating structure** | 3+ siblings with identical child roles | Strong |
| **Inside `main`** | Container is descendant of `main` landmark | Strong |
| **Named container** | `list`, `table`, `region` with a name | Moderate |
| **Not navigation** | Not inside `banner`, `contentinfo`, `navigation` | Filter |

#### Algorithm: Find the Link Container

```typescript
interface LinkContainerResult {
  locator: string;            // Durable Playwright locator
  linkLocator: string;        // Locator for links within container
  urlPattern: RegExp | null;  // Detected URL pattern (e.g., /\/job\/\w+/)
  linkCount: number;
  sampleUrls: string[];
}

function detectLinkContainer(tree: EnrichedNode[]): LinkContainerResult | null {
  // Step 1: Collect all links with their URLs and tree positions
  const links = collectLinks(tree);

  // Step 2: Find URL patterns (3+ links sharing a path structure)
  const patterns = detectUrlPatterns(links);
  if (patterns.length === 0) return null;

  const bestPattern = patterns[0];  // Most links matching

  // Step 3: Find the lowest common ancestor of matching links
  const matchingLinks = links.filter(l => bestPattern.regex.test(l.url));
  const container = findLowestCommonAncestor(matchingLinks);

  // Step 4: Generate a durable locator for the container
  const locator = generateContainerLocator(container);

  return {
    locator,
    linkLocator: `${locator}.getByRole('link')`,
    urlPattern: bestPattern.regex,
    linkCount: matchingLinks.length,
    sampleUrls: matchingLinks.slice(0, 3).map(l => l.url),
  };
}
```

#### URL Pattern Detection

The most reliable signal. If 10 links point to `/job/12345`, `/job/12346`,
`/job/12347`, there's a clear pattern:

```typescript
function detectUrlPatterns(links: LinkInfo[]): UrlPattern[] {
  // Group links by path structure
  // "/job/12345" → "/job/*"
  // "/vacature/senior-dev-amsterdam" → "/vacature/*"
  const pathGroups = new Map<string, LinkInfo[]>();

  for (const link of links) {
    try {
      const url = new URL(link.url, link.pageOrigin);
      const segments = url.pathname.split('/').filter(Boolean);
      if (segments.length < 2) continue;

      // Use first segment(s) as pattern key, last segment as wildcard
      const patternKey = '/' + segments.slice(0, -1).join('/') + '/*';
      if (!pathGroups.has(patternKey)) pathGroups.set(patternKey, []);
      pathGroups.get(patternKey)!.push(link);
    } catch {}
  }

  // Return groups with 3+ links, sorted by count desc
  return [...pathGroups.entries()]
    .filter(([, links]) => links.length >= 3)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([pattern, links]) => ({
      pattern,
      regex: new RegExp('^' + pattern.replace('*', '[^/]+') + '$'),
      count: links.length,
      links,
    }));
}
```

#### Generated Script (Index Page)

```javascript
// Durable: uses role + URL pattern (no CSS classes)
const links = await page.getByRole('list', { name: 'Job Results' })
  .getByRole('link')
  .all();

const urls = [];
for (const link of links) {
  const href = await link.getAttribute('href');
  if (href && /\/job\/[^/]+$/.test(href)) {
    urls.push(new URL(href, page.url()).href);
  }
}
```

#### When There's No Semantic Container

Not all sites use `<ul>/<li>`. Many use div soup:

```html
<div class="results">
  <div class="card"><a href="/job/123">Senior Dev</a>...</div>
  <div class="card"><a href="/job/456">Backend Eng</a>...</div>
</div>
```

The a11y tree shows this as:

```
- main:
  - heading "Results" [level=1]
  - generic:                                    ← no role, just a div
    - link "Senior Dev" [e1] → /job/123
    - text: Acme Corp — Amsterdam
  - generic:
    - link "Backend Eng" [e2] → /job/456
    - text: TechStartup — Remote
```

**Fallback: use the links themselves as anchors**

The link URL pattern is always there, regardless of container semantics:

```javascript
// No semantic container — anchor on the link URL pattern
const links = await page.locator('a[href*="/job/"]').all();

const urls = [];
for (const link of links) {
  urls.push(await link.getAttribute('href'));
}
```

`a[href*="/job/"]` is durable because:
- The URL structure is part of the site's routing, not its CSS
- Changing URL patterns is a **backend** change, not a frontend redesign
- It's the same signal the agent used during exploration

---

### Container 2: The Content Container (Detail Page)

On each detail page, we need the container that holds the actual content
(the vacancy text, product description, article body). This is the blob
we feed to `llm.extract()`.

#### How the Enriched A11y Tree Helps

```
- banner:
  - link "TechJobs" [e1] → /
  - navigation "Main": ...
- main:                                            ← CONTENT IS IN HERE
  - heading "Senior Full-Stack Developer" [level=1]
  - text: Acme Corp
  - text: Amsterdam, NL
  - text: Full-time · $95,000 - $120,000
  - heading "About the Role" [level=2]
  - text: We are looking for a senior full-stack developer...
  - heading "Requirements" [level=2]
  - list:
    - listitem: - text: 5+ years React/TypeScript
    - listitem: - text: Experience with Node.js
    - listitem: - text: PostgreSQL or similar
  - heading "Benefits" [level=2]
  - list:
    - listitem: - text: Remote-friendly
    - listitem: - text: €500/month learning budget
  - button "Apply Now" [e5]
- contentinfo:
  - link "Privacy" [e6] → /privacy
```

**Detection signals:**

| Signal | How to detect | Reliability |
|--------|--------------|-------------|
| **`<main>` element** | `role='main'` in tree | Best — explicit content landmark |
| **`<article>` element** | `role='article'` in tree | Very good — semantic content |
| **`[role="main"]`** | Explicit ARIA role | Very good |
| **Largest text region** | Count text nodes per subtree | Good fallback |
| **Defuddle/Readability** | Existing `contentExtractor.ts` logic | Good (already implemented) |

#### Priority Cascade for Content Container

```typescript
function detectContentContainer(tree: EnrichedNode[]): string {
  // 1. Explicit <main> element (most pages have one)
  const main = findByRole(tree, 'main');
  if (main) return `page.getByRole('main')`;

  // 2. Explicit <article> element
  const article = findByRole(tree, 'article');
  if (article) return `page.getByRole('article')`;

  // 3. Region with the most text content
  const largestRegion = findLargestTextRegion(tree);
  if (largestRegion) return generateLocator(largestRegion);

  // 4. Fallback: just use the page body
  return `page.locator('body')`;
}
```

#### How Reliable Is `<main>`?

Very. Here's why:

- **HTML spec requires it** — every page should have exactly one `<main>` element
- **SEO depends on it** — Google uses landmark roles for content identification
- **Screen readers depend on it** — it's the "skip to content" target
- **Frameworks enforce it** — React, Next.js, Nuxt, etc. all use `<main>` in their
  default layouts
- **Even if missing**, the a11y tree often has a computed `main` role from
  `[role="main"]` or framework-injected landmarks

In practice, ~85% of modern websites have a `<main>` element. For the
remaining 15%, `<article>` or the largest text region works.

#### Generated Script (Detail Page)

```javascript
// Navigate to detail page
await page.goto(url, { waitUntil: 'domcontentloaded' });

// Find content container (durable: <main> element)
const content = page.getByRole('main');
const text = await content.innerText();

// Let LLM parse the unstructured text
const data = await llm.extract(text, {
  title: { type: 'string' },
  company: { type: 'string' },
  location: { type: 'string' },
  salary: { type: 'string' },
  description: { type: 'string', description: '2-paragraph summary' },
  requirements: { type: 'array', items: { type: 'string' } },
  benefits: { type: 'array', items: { type: 'string' } },
  tags: { type: 'array', items: { type: 'string' } },
});
```

That's it. `page.getByRole('main')` + `innerText()` + `llm.extract()`.
No per-field selectors. No CSS classes. No XPath.

---

## The Complete Generated Script

Putting both containers together — the full scraper that the agent session
produces:

```javascript
// === INDEX PAGE ===
// Container 1: the list of vacancy links
await page.goto('https://techjobs.example.com/search?q=senior+developer', {
  waitUntil: 'domcontentloaded',
});

// Collect detail page URLs
const linkElements = await page.getByRole('list', { name: /job|result|vacanc/i })
  .getByRole('link')
  .all();

const urls = [];
for (const link of linkElements) {
  const href = await link.getAttribute('href');
  if (href && /\/job\/[^/]+/.test(href)) {
    urls.push(new URL(href, page.url()).href);
  }
}

// === DETAIL PAGES ===
// Container 2: the main content area
const results = [];
for (const url of urls) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  const content = await page.getByRole('main').innerText();

  const data = await llm.extract(content, {
    title: { type: 'string' },
    company: { type: 'string' },
    location: { type: 'string' },
    salary: { type: 'string' },
    description: { type: 'string', description: '2-paragraph summary' },
    requirements: { type: 'array', items: { type: 'string' } },
    tags: { type: 'array', items: { type: 'string' }, description: '5-8 relevant tags' },
  });

  if (!data._error) {
    results.push({ ...data, url });
  }
}

console.log(JSON.stringify(results));
```

**Selector count**: 2 (link container + content container)
**Fragility**: Low — `getByRole('list')` and `getByRole('main')` are semantic
**LLM calls**: 1 per detail page (~$0.0003 each with GPT-5 Nano)
**Cache hits**: 100% on re-run if pages haven't changed

---

## But What About Accessibility Done Wrong?

Your point: "if the accessibility is done right..." — but it often isn't.

### Scenario: No `<main>`, No `<article>`, No Roles

```html
<body>
  <div id="app">
    <div class="header">...</div>
    <div class="content-wrapper">
      <div class="page-content">
        <h1>Senior Developer</h1>
        <p>Acme Corp — Amsterdam</p>
        ...
      </div>
    </div>
    <div class="footer">...</div>
  </div>
</body>
```

The a11y tree shows:

```
- generic:
  - generic:
    - heading "Senior Developer" [level=1]
    - text: Acme Corp — Amsterdam
    ...
  - generic:
    - link "Privacy" → /privacy
```

No `main`. No `article`. Just anonymous `generic` nodes.

### Fallback Strategies

**Fallback 1: Use existing `contentExtractor.ts` / Defuddle**

We already have article extraction via Defuddle/Readability. These
algorithms find the main content by analyzing text density, link density,
and structural patterns — the same algorithms used by Firefox Reader View
and Pocket.

```javascript
// Instead of getByRole('main'), use our existing content extractor
const content = await page.getContent({ format: 'markdown', scope: 'article' });
const data = await llm.extract(content, schema);
```

This works because Defuddle doesn't need semantic HTML — it finds content
by heuristics (largest text block, highest text-to-link ratio, etc.).

**Fallback 2: Heading as content anchor**

If there's an `<h1>`, the content is almost always below it and above the
footer. The heading is the anchor:

```javascript
// Find everything from the h1 to the next major landmark
const h1 = page.getByRole('heading', { level: 1 });
const parent = h1.locator('..');
const content = await parent.innerText();
```

**Fallback 3: Page text minus navigation**

Strip known noise (header, footer, nav), keep the rest:

```javascript
const fullText = await page.innerText();

// Remove lines that are clearly navigation (very short, link-like)
const lines = fullText.split('\n');
const contentLines = lines.filter(line => {
  const trimmed = line.trim();
  return trimmed.length > 20;  // Skip short nav items
});
const content = contentLines.join('\n');
```

**Fallback 4: Use our enriched a11y tree format directly**

The enriched tree IS already a text representation of the page. Just feed
it to `llm.extract()`:

```javascript
const { snapshot } = await getEnrichedSnapshot(page, { mode: 'full' });
const data = await llm.extract(snapshot, schema);
```

The LLM can parse the tree format — it understands headings, text content,
and structure from the indentation. This is actually what the scraper agent
does during Phase 1 (strategy generation) anyway.

### The Cascade

```
Has <main>?           → page.getByRole('main').innerText()
Has <article>?        → page.getByRole('article').innerText()
Has <h1>?             → h1.locator('..').innerText()
Has Defuddle content? → page.getContent({ format: 'markdown', scope: 'article' })
Nothing works?        → page.getContent({ format: 'markdown', scope: 'full' })
```

Each level is less precise but still works. Even the worst case (full page
markdown) gives the LLM enough to extract structured data — it just has
more noise to filter through.

---

## Index Page: When There's No Semantic List

Same problem — no `<ul>`, no `<ol>`, just divs with links:

```html
<div class="search-results">
  <div class="result-card">
    <a href="/job/123">Senior Dev</a>
    <span>Acme Corp</span>
  </div>
  <div class="result-card">
    <a href="/job/456">Backend Eng</a>
    <span>TechStartup</span>
  </div>
</div>
```

### The URL Pattern Is Always There

Regardless of how terrible the HTML is, the **link URLs** have structure.
If there are 15 links to `/job/*`, that's the signal:

```javascript
// Works on any page, regardless of accessibility
const links = await page.locator('a[href]').all();
const urls = [];

for (const link of links) {
  const href = await link.getAttribute('href');
  if (href && /\/job\//.test(href)) {
    urls.push(new URL(href, page.url()).href);
  }
}
```

`a[href*="/job/"]` is the single most durable selector for link collection
because URL patterns are a **routing concern**, not a **CSS concern**.
Sites redesign their CSS 10x more often than they change their URL structure.

### When URL Patterns Don't Work

Some sites don't have clean URL patterns (everything is `/page?id=123`,
or the links are JavaScript-driven):

```javascript
// Fallback: let the LLM identify relevant links from the page
const pageMarkdown = await page.getContent({ format: 'links', scope: 'full' });
const relevant = await llm.extract(JSON.stringify(pageMarkdown), {
  urls: {
    type: 'array',
    items: { type: 'string' },
    description: 'Only the links that point to individual job vacancy detail pages',
  },
});
```

This costs one LLM call on the index page but is maximally durable —
the LLM understands which links are "vacancy detail pages" vs navigation.

---

## How the Agent Session Discovers Containers

During an interactive agent session (Phase 1 in the scraper plans), the
agent explores the page and identifies the two containers. Here's what it
records:

```typescript
interface ScraperBlueprint {
  // Index page
  index: {
    url: string;
    linkContainer: ContainerSelector;
    urlPattern: RegExp | null;
    pagination?: {
      type: 'next-button' | 'page-numbers' | 'infinite-scroll' | 'url-pattern';
      locator?: string;        // For next-button: getByRole('button', { name: 'Next' })
      urlTemplate?: string;    // For url-pattern: /search?page={n}
    };
  };

  // Detail page
  detail: {
    contentContainer: ContainerSelector;
    extractionSchema: object;   // JSON Schema for llm.extract()
  };
}

interface ContainerSelector {
  // Ordered by durability — try first, fall back
  primary: string;              // e.g., "page.getByRole('main')"
  fallbacks: string[];          // e.g., ["page.getByRole('article')", "page.locator('body')"]
  method: 'innerText' | 'markdown' | 'atree';  // How to extract text from container
}
```

### Agent Discovery Flow

```
Step 1: Navigate to index URL
Step 2: Read enriched a11y tree
Step 3: Identify link container:
  - Look for repeating links with URL pattern
  - Find their common parent container
  - Generate locator for that container
Step 4: Click first detail link
Step 5: Read enriched a11y tree of detail page
Step 6: Identify content container:
  - Try <main>, then <article>, then h1.parent, then Defuddle
  - Verify it contains the expected content
Step 7: Record ContainerSelector for both
Step 8: Generate script from blueprint
```

---

## Practical Durability Assessment

| Component | What changes? | How often? | Impact |
|-----------|-------------|-----------|--------|
| URL patterns (`/job/*`) | Backend routing rewrite | Rare (years) | Script breaks, needs regen |
| `<main>` element | Site redesign | Rare (years) | Usually survives |
| `<article>` element | Site redesign | Rare | Usually survives |
| `<h1>` content | Editorial decision | Per-page (but tag stays) | Locator survives, text changes |
| List/table roles | Site redesign | Occasionally | May need healing |
| CSS classes (`.card`) | Any frontend sprint | Frequently | **Breaks** — avoid |
| `innerText()` output | Any content change | Constantly | Doesn't matter (LLM parses it) |
| `llm.extract()` schema | User changes requirements | Manual | Script updated by user |

**The beauty of the two-container approach**: only 2 selectors can break
(link container + content container), and both target **structural landmarks**
that change infrequently. All content parsing is delegated to `llm.extract()`,
which is format-agnostic and never breaks from CSS changes.

---

## Relationship to Other Docs

| Doc | Role |
|-----|------|
| **06-ref-to-selector.md** | Interactive elements during agent session → durable locators |
| **07-content-selectors.md** (this) | Content containers for scraping → two-container pattern |
| **scraper/01-architecture.md** | Overall scraper architecture (Phase 1/2/3) |
| **scraper/02-llm-tools.md** | `llm.extract()` — the content parser |
| **scraper/03-auto-healing.md** | When containers break → re-detect them |

The two-container pattern **simplifies auto-healing** dramatically:
- Old approach: heal N broken CSS selectors (one per field)
- New approach: heal at most 2 container selectors, `llm.extract()` handles the rest
