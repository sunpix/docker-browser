# Autonomous Scraper — Strategy Generation Agent

> How the AI agent analyzes a website and generates a reusable Playwright extraction strategy.

---

## Overview

Strategy generation is the most critical phase. The agent must understand the website's structure deeply enough to produce a strategy that:

1. Navigates to the right pages
2. Handles pagination (if any)
3. Extracts the right data using a smart mix of Playwright selectors and `llm.extract()` calls
4. Filters links by URL pattern when possible, by LLM when necessary
5. Produces output matching the expected schema
6. Includes a `validate()` function that catches broken output

## Agent Design: scraperAgent.ts

The scraper agent builds on the `agentOrchestrator` pattern from the agent research, but with a specialized goal: it **generates a strategy** (Playwright script + validation function).

### Agent Loop

```
┌────────────────────────────────────────────────────────────────┐
│  scraperAgent: Create Extraction Strategy                      │
│                                                                │
│  Input: { url, prompt, schema?, config }                      │
│  Output: { strategy, validate_fn, schema, fingerprint,        │
│            testOutput }                                        │
│                                                                │
│  Step 1: NAVIGATE & OBSERVE                                   │
│  ├─ Navigate to URL                                           │
│  ├─ Wait for page load                                        │
│  ├─ Get accessibility tree                                    │
│  ├─ Get markdown content                                      │
│  ├─ Get all links + analyze URL patterns                      │
│  └─ Identify page structure                                   │
│                                                                │
│  Step 2: ANALYZE PAGE                                         │
│  ├─ Is this a listing page? (multiple similar items)          │
│  ├─ Is this a single item page?                               │
│  ├─ Is there pagination? (next button, page numbers, scroll)  │
│  ├─ Are there detail page links?                              │
│  ├─ Can detail links be filtered by URL pattern?              │
│  │   (e.g., all match /vacature/*)                            │
│  ├─ What data can be extracted via selectors? (cheap)         │
│  └─ What needs llm.extract()? (necessary only)               │
│                                                                │
│  Step 3: EXPLORE (if needed)                                  │
│  ├─ Click into first detail page                              │
│  ├─ Analyze detail page structure                             │
│  ├─ Identify which fields need LLM vs selectors              │
│  ├─ Go back to listing                                        │
│  ├─ Check pagination (click "next" or page 2)                │
│  └─ Verify listing structure is consistent                    │
│                                                                │
│  Step 4: GENERATE STRATEGY + VALIDATE                         │
│  ├─ Build Playwright strategy with llm.extract() calls        │
│  ├─ Use URL patterns for link filtering where possible        │
│  ├─ Use Playwright selectors for simple data (titles, links)  │
│  ├─ Use llm.extract() for unstructured/semantic data          │
│  ├─ Write validate() function for the expected output         │
│  └─ Include JSON output via console.log                       │
│                                                                │
│  Step 5: TEST & VALIDATE                                      │
│  ├─ Execute generated strategy via scriptRunner               │
│  ├─ Run validate() on the output                              │
│  ├─ Parse output, validate against schema                     │
│  ├─ If failed: analyze error, fix strategy, retry (max 3x)   │
│  └─ Return validated strategy + test output                   │
│                                                                │
│  Step 6: STORE                                                │
│  ├─ Save strategy to scraperStore                             │
│  ├─ Save validate() function                                  │
│  ├─ Save inferred/provided schema                             │
│  ├─ Save page fingerprint                                     │
│  └─ Save test output as reference                             │
└────────────────────────────────────────────────────────────────┘
```

### System Prompt for Strategy Generation

```
You are a web scraping expert. Your task is to analyze a website and generate a
Playwright strategy (script) that extracts structured data from it.

## Context

You are operating inside FrontBrowser, a browser automation system. You will:
1. Observe the page structure (via accessibility tree and markdown)
2. Understand the layout (listing, pagination, detail pages)
3. Generate a Playwright strategy that extracts data
4. Generate a validate() function that checks for bad output

## Available in Generated Strategies

The strategy runs in a sandboxed environment with these globals:

### Page interaction (Playwright Page object)
- `page.goto(url)` — Navigate
- `page.waitForLoadState('networkidle')` — Wait for page to settle
- `page.waitForSelector(selector)` — Wait for element
- `page.$$(selector)` — Find all elements matching selector
- `page.$(selector)` — Find first element
- `page.textContent(selector)` — Get text
- `page.getAttribute(selector, name)` — Get attribute
- `page.innerHTML(selector)` — Get inner HTML
- `page.evaluate(fn)` — Run JS in browser context
- `page.click(selector)` — Click element
- `page.goBack()` — Go back
- `page.url()` — Current URL
- `page.title()` — Page title

### Content extraction
- `page.getContent({ format, scope })` — Get page content
  - format: 'markdown' | 'html' | 'json' | 'links' | 'atree'
  - scope: 'article' | 'full' | CSS selector
  - Returns: { content, format, scope, url, title }

### LLM tool (cheap, cached, for text→JSON conversion)
- `llm.extract(content, schema, instruction?)` — Single tool for all extraction needs
  - Can extract structured data, summarize, generate tags, classify — all via schema
  - Returns JSON matching schema, OR { _error: true, message: "why" } if extraction fails
  - CACHED: same content + schema + instruction = same response (free)
  - Uses cheapest model (GPT-5 Nano)

### Output
- `console.log(JSON.stringify(result))` — Output final JSON (MUST be the last line)

## Strategy Generation Rules

### Cost Optimization (Critical!)
1. **Use Playwright for simple, reliable extraction** — If a title is in `<h1>`, use
   `page.textContent('h1')`. Don't waste an LLM call on things selectors can handle.
2. **Use llm.extract() ONLY for**:
   - Unstructured text → structured data (e.g., free-text requirements → array)
   - Semantic tasks (summarization, tagging, classification)
   - Content that has no reliable selector
3. **Combine multiple fields in ONE llm.extract() call** — Instead of calling it 3 times
   for summary, tags, and requirements, pass one schema with all three fields.
4. **Pass compact content** — Use markdown or accessibility tree, not full HTML.
   Smaller input = cheaper + faster.

### Link Filtering
5. **Prefer URL pattern matching over LLM for gathering links**:
   - If detail page links follow a pattern (e.g., `/vacature/*`, `/job/*`), filter with
     JavaScript: `links.filter(l => /\/vacature\//.test(l.href))`
   - Only use `llm.extract()` for link filtering when there's no clear URL pattern and
     the page has many mixed/unrelated links
6. **Document the URL pattern** in a comment so healing can check if it still applies

### Page Navigation
7. **For listing pages**: Use CSS selectors to identify repeating items or extract links,
   then navigate to detail pages
8. **For detail pages**: Use `page.getContent()` to get article content, then
   `llm.extract()` for semantic fields
9. **Pagination**: Detect pattern and iterate:
   - "Next" button: `page.click('a[rel="next"]')` or similar
   - Page numbers: iterate URLs `?page=1`, `?page=2`, etc.
   - Infinite scroll: `page.mouse.wheel(0, 5000)` + wait
   - "Load more" button: click in a loop

### Output Format
10. **Output must match the user's schema**. If no schema provided, infer one from the
    page content and the user's prompt.
11. **Always include metadata**:
    ```json
    { ...user_schema_fields, "metadata": { "url", "scraped_at", "pages_scraped", "total_items" } }
    ```
12. **Error resilience**: Wrap detail page visits in try/catch. If one item fails,
    log the error and continue. If llm.extract() returns `_error`, collect it but continue.

## validate() Function Rules

After generating the strategy, also generate a `validate(output)` function that returns
`{ valid: boolean, errors: Array<{ type: string, message: string }> }`.

The validate function should check:
- The main data array exists and is not empty
- llm.extract() error items (`_error: true`) are less than 50% of results
- Required fields are populated in most items
- Data looks reasonable (titles aren't too long, prices are numbers, etc.)

## User's Prompt
{prompt}

## Output Schema
{schema ? JSON.stringify(schema, null, 2) : 'Infer an appropriate schema from the page content and the prompt.'}
```

## Example Generated Strategy

This is what the agent would produce for a typical job listing site:

```javascript
// Strategy: TechCorp Careers
// Generated: 2026-02-22
// URL: https://techcorp.com/careers
// Link pattern: /careers/{slug} (URL filter, no LLM needed)

const MAX_PAGES = 5;
const BASE_URL = 'https://techcorp.com/careers';
const items = [];
const errors = [];

await page.goto(BASE_URL);
await page.waitForLoadState('networkidle');

let pageNum = 0;
while (pageNum < MAX_PAGES) {
  pageNum++;

  // Get job links using URL pattern (no LLM needed)
  const jobLinks = await page.evaluate(() =>
    Array.from(document.querySelectorAll('a[href]'))
      .map(a => ({ url: a.href, text: a.textContent?.trim() }))
      .filter(l => /\/careers\/[^/]+$/.test(new URL(l.url).pathname))
      .filter(l => l.text && l.text.length > 3)
  );

  if (jobLinks.length === 0) break;

  for (const { url } of jobLinks) {
    try {
      await page.goto(url);
      await page.waitForLoadState('domcontentloaded');

      // Playwright for simple fields
      const title = await page.textContent('h1').catch(() => null);
      const location = await page.$eval('.job-location', el => el.textContent.trim()).catch(() => null);

      // LLM for semantic extraction (one call for everything that needs intelligence)
      const md = await page.getContent({ format: 'markdown', scope: 'article' });
      const extracted = await llm.extract(md.content, {
        type: 'object',
        properties: {
          company: { type: 'string' },
          salary: { type: 'string', description: 'Salary range if mentioned' },
          type: { type: 'string', enum: ['Full-time', 'Part-time', 'Contract', 'Internship'] },
          requirements: { type: 'array', items: { type: 'string' } },
          summary: { type: 'string', description: 'Exactly 2 paragraphs summarizing the role' },
          tags: { type: 'array', items: { type: 'string' }, description: '5-8 relevant tags' },
          posted_date: { type: 'string', description: 'ISO 8601 date if found' },
        },
      });

      if (extracted._error) {
        errors.push({ url, error: extracted.message });
        continue;
      }

      items.push({
        title: title || extracted.title,
        location,
        ...extracted,
        url,
      });
    } catch (err) {
      errors.push({ url, error: err.message });
    }
  }

  // Pagination
  const nextBtn = await page.$('a.pagination-next, a[rel="next"]');
  if (!nextBtn) break;
  await nextBtn.click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);
}

console.log(JSON.stringify({
  jobs: items,
  metadata: {
    url: BASE_URL,
    scraped_at: new Date().toISOString(),
    total_items: items.length,
    pages_scraped: pageNum,
    errors: errors.length > 0 ? errors : undefined,
  },
}));
```

**Corresponding validate() function:**
```javascript
function validate(output) {
  const errors = [];

  if (!output.jobs || !Array.isArray(output.jobs)) {
    errors.push({ type: 'missing_data', message: 'No jobs array in output' });
    return { valid: false, errors };
  }

  if (output.jobs.length === 0) {
    errors.push({ type: 'empty_results', message: 'Jobs array is empty' });
    return { valid: false, errors };
  }

  // Check for llm.extract() error items
  const errorItems = output.jobs.filter(j => j._error);
  if (errorItems.length > output.jobs.length * 0.5) {
    errors.push({
      type: 'extraction_errors',
      message: `${errorItems.length}/${output.jobs.length} items failed extraction`,
    });
    return { valid: false, errors };
  }

  // Required fields check
  const validJobs = output.jobs.filter(j => !j._error);
  const missingTitle = validJobs.filter(j => !j.title);
  if (missingTitle.length > validJobs.length * 0.3) {
    errors.push({ type: 'missing_fields', message: `${missingTitle.length} jobs missing title` });
  }

  // Sanity checks
  const suspicious = validJobs.filter(j =>
    (j.title && j.title.length > 200) ||
    (j.title && j.title.includes('<'))
  );
  if (suspicious.length > 2) {
    errors.push({ type: 'data_quality', message: `${suspicious.length} items have suspicious data` });
  }

  return { valid: errors.length === 0, errors };
}
```

## Integration with agentOrchestrator

The scraper agent reuses existing infrastructure:

```typescript
// scraperAgent.ts leverages:
import { routeCompletion } from './modelRouter.js';           // LLM routing
import { getContent, getEnrichedSnapshot } from './contentExtractor.js';  // Page reading
import { runScript } from './scriptRunner.js';                // Strategy execution
import { getPage } from './sessionManager.js';                // Browser access
```

It uses a **fixed sequence of LLM calls** (not an open-ended agent loop):

1. **Observe call**: Send page atree + markdown + links to LLM, ask for analysis
2. **Explore call** (optional): Navigate to detail page, observe again, go back
3. **Generate call**: Send analysis + observations to LLM, ask for strategy + validate()
4. **Fix call** (if testing fails): Send strategy + error to LLM, ask for fix

This is more token-efficient than a general-purpose agent loop (4–6 LLM calls vs. potentially 25+).

### SSE Events During Generation

```
event: status    — Phase/progress updates
event: thought   — Agent's reasoning + emotion
event: complete  — Final result
event: error     — If generation fails
```

**Thought events** expose the agent's reasoning to the user:

```
event: thought
data: {
  "phase": "analyzing",
  "message": "I see 24 links on this page. 15 of them match /vacature/{slug} — I'll use URL filtering.",
  "emotion": "confident"
}

event: thought
data: {
  "phase": "exploring",
  "message": "The detail page has job info in a <div class='vacancy-detail'> but requirements are in free text. I'll use page.textContent() for title/location and llm.extract() for requirements, summary and tags.",
  "emotion": "focused"
}

event: thought
data: {
  "phase": "testing",
  "message": "First test run extracted 15 jobs. 14 passed validation, 1 returned _error because it was a 'general info' page, not a job. That's fine — the validate() function catches this.",
  "emotion": "satisfied"
}
```

**Emotion vocabulary**: `curious`, `confident`, `focused`, `confused`, `hopeful`, `satisfied`, `concerned`, `determined`, `surprised`
