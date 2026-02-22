# Autonomous Scraper — Script Generation Agent

> How the AI agent analyzes a website and generates a reusable Playwright extraction script.

---

## Overview

Script generation is the most critical phase. The agent must understand the website's structure deeply enough to produce a script that:

1. Navigates to the right pages
2. Handles pagination (if any)
3. Extracts the right data using a mix of selectors and LLM tools
4. Is resilient to minor page variations
5. Produces output matching the expected schema

## Agent Design: scraperAgent.ts

The scraper agent builds on the `agentOrchestrator` pattern from the agent research, but with a specialized goal: instead of performing arbitrary browser tasks, it **generates a Playwright script**.

### Agent Loop

```
┌───────────────────────────────────────────────────────────────┐
│  scraperAgent: Create Extraction Script                       │
│                                                               │
│  Input: { url, type, schema?, config }                       │
│  Output: { script, inferredSchema, fingerprint, testOutput } │
│                                                               │
│  Step 1: NAVIGATE & OBSERVE                                  │
│  ├─ Navigate to URL                                          │
│  ├─ Wait for page load                                       │
│  ├─ Get accessibility tree                                   │
│  ├─ Get markdown content                                     │
│  └─ Get page links                                           │
│                                                               │
│  Step 2: ANALYZE PAGE TYPE                                   │
│  ├─ Is this a listing page? (multiple similar items)         │
│  ├─ Is this a single item page?                              │
│  ├─ Is there pagination?                                     │
│  ├─ Are there detail page links?                             │
│  └─ What data fields are available?                          │
│                                                               │
│  Step 3: EXPLORE (if needed)                                 │
│  ├─ Click into first detail page                             │
│  ├─ Analyze detail page structure                            │
│  ├─ Go back to listing                                       │
│  ├─ Check pagination (click "next" or page 2)               │
│  └─ Analyze second page structure                            │
│                                                               │
│  Step 4: GENERATE SCRIPT                                     │
│  ├─ Build Playwright script with llm.* calls                 │
│  ├─ Include pagination handling                              │
│  ├─ Include detail page navigation                           │
│  └─ Include JSON output via console.log                      │
│                                                               │
│  Step 5: TEST & VALIDATE                                     │
│  ├─ Execute generated script via scriptRunner                │
│  ├─ Parse output, validate against schema                    │
│  ├─ If failed: analyze error, fix script, retry (max 3x)    │
│  └─ Return validated script + test output                    │
│                                                               │
│  Step 6: STORE                                               │
│  ├─ Save script to scraperStore                              │
│  ├─ Save inferred/provided schema                            │
│  ├─ Save page fingerprint                                    │
│  └─ Save test output as reference                            │
└───────────────────────────────────────────────────────────────┘
```

### System Prompt for Script Generation

```
You are a web scraping expert. Your task is to analyze a website and generate a
Playwright script that extracts structured data from it.

## Context

You are operating inside FrontBrowser, a browser automation system. You will:
1. Observe the page structure (via accessibility tree and markdown)
2. Understand the layout (listing, pagination, detail pages)
3. Generate a Playwright script that extracts data

## Available in Generated Scripts

The generated script runs in a sandboxed environment with these globals:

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

### LLM tools (cheap, for text→JSON conversion)
- `llm.extract(content, schema, instruction?)` — Extract structured data from text
- `llm.extractList(content, itemSchema, instruction?)` — Extract array of items
- `llm.summarize(content, maxWords?)` — Summarize text
- `llm.generateTags(content, existingTags?)` — Generate tags
- `llm.classify(content, categories)` — Classify text

### Output
- `console.log(JSON.stringify(result))` — Output final JSON (MUST be the last line)

## Script Generation Rules

1. **Prefer getContent() + llm.extract() over complex CSS selectors**
   - CSS selectors break when sites change
   - `page.getContent({ format: 'markdown' })` + `llm.extract()` is more resilient
   - Use CSS selectors only for: navigation (clicking links), finding container elements,
     and distinguishing list items from each other

2. **For listing pages**: Use CSS selectors to identify repeating items, then use
   `llm.extract()` on each item's content

3. **For detail pages**: Navigate to each detail URL, use `page.getContent()` to get
   the full article, then `llm.extract()` to parse it

4. **Pagination**: Detect pagination pattern and iterate. Common patterns:
   - "Next" button: `page.click('a[rel="next"]')` or similar
   - Page numbers: iterate URLs `?page=1`, `?page=2`, etc.
   - Infinite scroll: `page.mouse.wheel(0, 5000)` + wait + check for new items
   - "Load more" button: click it in a loop

5. **Output format**: Always output a JSON object with this structure:
   ```json
   {
     "items": [...],
     "metadata": {
       "url": "source URL",
       "scraped_at": "ISO date",
       "pages_scraped": N,
       "total_items": N
     }
   }
   ```

6. **Error resilience**: Wrap detail page visits in try/catch. If one item fails,
   log the error and continue to the next item.

7. **Be efficient**: Don't extract more pages than configured `maxPages`.

## Output Schema
{schema ? JSON.stringify(schema, null, 2) : 'Infer an appropriate schema from the page content.'}

## Scraper Type
Type: {type}
{type === 'jobs' ? 'Focus on: title, company, location, description, requirements, salary, type (full-time/part-time), posted date, URL' : ''}
{type === 'products' ? 'Focus on: name, price, description, images, category, availability, URL' : ''}
{type === 'articles' ? 'Focus on: title, author, date, content, summary, tags, URL' : ''}
```

## Example Generated Script (Jobs)

This is what the agent would produce for a typical job listing site:

```javascript
// Scraper: TechCorp Careers
// Generated: 2026-02-22
// URL: https://techcorp.com/careers

const MAX_PAGES = 3;
const BASE_URL = 'https://techcorp.com/careers';
const items = [];

// Navigate to listing page
await page.goto(BASE_URL);
await page.waitForLoadState('networkidle');

for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
  // Get all job card links on current page
  const jobLinks = await page.evaluate(() => {
    const cards = document.querySelectorAll('.careers-list .job-card');
    return Array.from(cards).map(card => ({
      url: card.querySelector('a')?.href,
      title: card.querySelector('.job-title')?.textContent?.trim(),
    }));
  });

  if (jobLinks.length === 0) break;

  // Visit each job detail page
  for (const { url, title } of jobLinks) {
    if (!url) continue;
    try {
      await page.goto(url);
      await page.waitForLoadState('domcontentloaded');

      // Get page content as markdown
      const content = await page.getContent({ format: 'markdown', scope: 'article' });

      // Extract structured data using cheap LLM
      const job = await llm.extract(content.content, {
        type: 'object',
        properties: {
          title: { type: 'string' },
          company: { type: 'string' },
          location: { type: 'string' },
          salary: { type: 'string' },
          type: { type: 'string', enum: ['Full-time', 'Part-time', 'Contract', 'Internship'] },
          description: { type: 'string', description: 'First 500 chars of job description' },
          requirements: { type: 'array', items: { type: 'string' } },
          posted_date: { type: 'string' },
        },
        required: ['title'],
      });

      // Add summary and tags
      const summary = await llm.summarize(content.content, 80);
      const tags = await llm.generateTags(content.content, [
        'frontend', 'backend', 'fullstack', 'devops', 'data', 'mobile',
        'remote', 'hybrid', 'onsite', 'senior', 'junior', 'mid',
      ]);

      items.push({
        ...job,
        summary,
        tags,
        url,
        scraped_title: title,
      });
    } catch (err) {
      console.log(`Error scraping ${url}: ${err.message}`);
    }
  }

  // Pagination: click next page
  const nextButton = await page.$('a.pagination-next, a[rel="next"], .next-page a');
  if (!nextButton || pageNum >= MAX_PAGES) break;
  await nextButton.click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1000);
}

// Output results
console.log(JSON.stringify({
  items,
  metadata: {
    url: BASE_URL,
    scraped_at: new Date().toISOString(),
    total_items: items.length,
    pages_scraped: Math.min(pageNum, MAX_PAGES),
  },
}));
```

## Scraper Types & Presets

The `type` parameter provides domain-specific guidance to the agent:

| Type | Default Schema Fields | Exploration Strategy |
|------|----------------------|---------------------|
| `jobs` | title, company, location, salary, type, description, requirements, tags | List→detail, paginate |
| `products` | name, price, currency, description, images, category, url | Grid→detail or list, paginate |
| `articles` | title, author, date, content, summary, tags, url | List→detail, paginate |
| `events` | title, date, location, description, url, price | List, maybe detail |
| `generic` | Inferred from page content | Auto-detect |

For `generic` type, the agent infers the schema from what it sees on the page. This makes the system usable for any website, not just predefined types.

## Testing & Validation During Generation

The agent tests its generated script up to 3 times:

```
Generate Script (attempt 1)
        │
        ▼
   Run Script
        │
        ▼
  Validate Output
        │
   ┌────┴────┐
   │         │
 PASS      FAIL
   │         │
   │    Analyze error
   │    Adjust script
   │         │
   │    Run Script (attempt 2)
   │         │
   │    Validate Output
   │         │
   │    ┌────┴────┐
   │    │         │
   │  PASS      FAIL
   │    │         │
   │    │    Last attempt (3)
   │    │    Major script rewrite
   │    │         │
   ▼    ▼         ▼
  Store script   Return error
  + fingerprint  + partial results
```

The agent receives the error/validation feedback and can modify the script. Typical fixes:
- Wrong selector → try broader/different selector
- Timeout → add `waitForSelector` or increase timeout
- Empty content → switch from `scope: 'article'` to `scope: 'full'`
- JSON parse error → fix `llm.extract` schema or add error handling

## Integration with agentOrchestrator

The scraper agent reuses the existing agent infrastructure:

```typescript
// scraperAgent.ts leverages:
import { routeCompletion } from './modelRouter.js';  // Model routing (existing)
import { getContent, getEnrichedSnapshot } from './contentExtractor.js';  // Page reading (existing)
import { runScript } from './scriptRunner.js';  // Script execution (existing)
import { getPage } from './sessionManager.js';  // Browser access (existing)
```

It does NOT use the full `agentOrchestrator.ts` observe-think-act loop because the scraper agent has a more specific, structured workflow (not open-ended browsing). Instead, it runs a fixed sequence of LLM calls:

1. **Observe call**: Send page atree + markdown to LLM, ask for analysis
2. **Explore call** (optional): Based on analysis, navigate to detail page, observe again
3. **Generate call**: Send analysis + observations to LLM, ask for script
4. **Fix call** (if needed): Send script + error to LLM, ask for fix

This is more token-efficient than a general-purpose agent loop (4–6 LLM calls vs. potentially 25+).
