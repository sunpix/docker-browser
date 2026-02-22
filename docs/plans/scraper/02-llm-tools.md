# Autonomous Scraper — LLM Tool: `llm.extract()`

> A single, cached LLM tool injected into the Playwright strategy sandbox. Does everything: extraction, summarization, tagging, classification — all via the schema you pass it.

---

## Why One Tool?

Multiple specialized tools add complexity without benefit. A single `llm.extract()` with a flexible schema can do all of it:

- **Extract structured data**: `llm.extract(text, { title: 'string', company: 'string' })`
- **Summarize**: `llm.extract(text, { summary: 'string' }, 'Summarize in 2 paragraphs')`
- **Generate tags**: `llm.extract(text, { tags: 'string[]' }, 'Generate relevant tags')`
- **Classify**: `llm.extract(text, { category: 'string', enum: [...] })`
- **All at once**: `llm.extract(text, { title: 'string', summary: 'string', tags: 'string[]' })`

One tool, one cache, one interface.

## How It Works

```
┌─────────────────────────────────────────────────────────┐
│              Generated Strategy Script                   │
│                                                         │
│  // Playwright: navigate + get text (free)              │
│  await page.goto(url);                                  │
│  const md = await page.getContent({format:'markdown'}); │
│                                                         │
│  // LLM: extract everything in one call (~$0.0005)     │
│  const result = await llm.extract(md.content, {         │
│    title: 'string',                                     │
│    summary: { type: 'string',                           │
│               description: '2 paragraph summary' },     │
│    tags: { type: 'array', items: 'string' },            │
│  });                                                    │
│                                                         │
│  if (result.status === 'success') {                     │
│    items.push(result.data);                             │
│  } else {                                               │
│    errors.push({ url, ...result });                     │
│  }                                                      │
└─────────────────────────────────────────────────────────┘
```

## `llm.extract(content, schema, instruction?)`

```typescript
interface ExtractCall {
  content: string;       // Markdown, a11y tree, or plain text
  schema: object;        // JSON Schema describing desired output
  instruction?: string;  // Optional additional guidance
}

// Always returns a status wrapper:
type ExtractResult =
  | { status: 'success'; data: any }      // data matches the schema
  | { status: 'error'; message: string }  // LLM couldn't extract (wrong content)
```

### Return Value: Always a Status Wrapper

Every `llm.extract()` call returns a clean status object. The LLM can **refuse extraction** when the content doesn't match — instead of hallucinating, it returns an error:

```javascript
// Success case:
const result = await llm.extract(markdown, jobSchema);
// → { status: "success", data: { title: "Senior Dev", company: "TechCorp", ... } }

// Error case (page doesn't contain job data):
const result = await llm.extract(markdown, jobSchema);
// → { status: "error", message: "This page contains a blog post, not a job listing" }
```

**Why errors are a feature, not a failure:**

When a strategy visits 20 pages and 2 of them are "about us" pages, the LLM correctly returns `{ status: "error" }` for those 2. This is *good behavior* — the LLM refused to hallucinate fake job data. The strategy collects these errors and the run still succeeds with 18 good items and 2 informational errors.

Errors only become a problem when there are zero successful extractions or the data itself is malformed — that's when healing kicks in.

### Strategy Pattern: Handling Results

```javascript
const result = await llm.extract(md.content, jobSchema);

if (result.status === 'error') {
  // Informational — this page wasn't what we expected, move on
  errors.push({ url: page.url(), source: 'llm.extract', message: result.message });
  continue;
}

// Success — use the extracted data
items.push(result.data);
```

### Agent Guidelines for LLM Usage

The agent generating the strategy must understand these principles:

1. **Use Playwright for simple, reliable extraction** — If a title is in an `<h1>` tag, use `page.textContent('h1')`, don't waste an LLM call
2. **Use `llm.extract()` for unstructured content** — Free-text descriptions, mixed-format requirements lists, dates in various formats
3. **Use `llm.extract()` for semantic tasks** — Summarization, tagging, classification (things selectors can't do)
4. **Combine in one call** — Instead of separate calls for summary + tags + requirements, put them all in one schema
5. **Pass compact content** — Markdown or accessibility tree, not full HTML. Smaller input = cheaper + faster
6. **Don't use LLM for link filtering if a URL pattern works** — If all job links are `/vacature/*`, filter with JS, not LLM

### Caching

Same `content + schema + instruction` = same output. Cached responses skip the LLM entirely.

```
  llm.extract(content, schema, instruction)
       │
       ▼
  Hash(content + schema + instruction) → cache_key
       │
       ▼
  ┌─────────────┐     ┌──────────────┐
  │ Cache lookup │────>│ Cache HIT    │──> Return cached { status, data }
  │             │     │ (SQLite)     │    (increment hit_count)
  └──────┬──────┘     └──────────────┘
         │
    Cache MISS
         │
         ▼
  ┌──────────────┐
  │ Call LLM     │
  │ (GPT-5 Nano) │
  └──────┬───────┘
         │
         ▼
  ┌──────────────┐
  │ Store in     │
  │ cache table  │──> Return fresh { status, data }
  └──────────────┘
```

**Cache management** via admin page:
- View all cached entries with content preview, schema, hit count, age
- Delete individual entries or clear all
- See cache hit rate and cost savings

### LLM Prompt

```
System: You are a data extraction assistant. Extract structured information from the
provided text according to the JSON schema below.

RULES:
- If extraction succeeds, return: {"status": "success", "data": { ...extracted fields... }}
- If the text does NOT contain the requested information, return:
  {"status": "error", "message": "brief explanation of why extraction failed"}
- Do not hallucinate or guess missing data — use null for missing optional fields
- Be precise with dates (ISO 8601 when possible)
- Return ONLY valid JSON, no explanation, no markdown fences

Schema for the "data" field:
{schema}
{instruction ? `\nAdditional instruction: ${instruction}` : ''}

User: {content}
```

**Model**: GPT-5 Nano ($0.05/$0.40 per M tokens) — cheapest available
**Temperature**: 0.1 (deterministic, consistent)

## Implementation: `llmTools.ts`

```typescript
/**
 * LLM Tools — Single llm.extract() with status wrapper and response caching.
 * Injected into the scriptRunner sandbox as the `llm` global.
 */

import { routeCompletion } from './modelRouter.js';
import { getCachedResponse, setCachedResponse } from './scraperStore.js';
import { createHash } from 'crypto';
import { createLogger } from './logger.js';

const log = createLogger('LLMTools');

interface LLMCallTracker {
  calls: number;
  cacheHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

type ExtractResult =
  | { status: 'success'; data: any }
  | { status: 'error'; message: string };

export function createLLMTools(tenantId: string): {
  tools: { extract: Function };
  tracker: LLMCallTracker;
} {
  const tracker: LLMCallTracker = {
    calls: 0,
    cacheHits: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };

  const tools = {
    async extract(
      content: string,
      schema: object,
      instruction?: string
    ): Promise<ExtractResult> {
      const truncated = content.slice(0, 15000);

      // Check cache
      const cacheKey = createHash('sha256')
        .update(truncated + JSON.stringify(schema) + (instruction || ''))
        .digest('hex');

      const cached = getCachedResponse(cacheKey);
      if (cached) {
        tracker.cacheHits++;
        return cached;
      }

      // Build prompt
      const systemPrompt = `You are a data extraction assistant. Extract structured information from the provided text according to the JSON schema below.

RULES:
- If extraction succeeds, return: {"status": "success", "data": { ...extracted fields... }}
- If the text does NOT contain the requested information, return:
  {"status": "error", "message": "brief explanation of why extraction failed"}
- Do not hallucinate or guess missing data — use null for missing optional fields
- Be precise with dates (ISO 8601 when possible)
- Return ONLY valid JSON, no explanation, no markdown fences

Schema for the "data" field:
${JSON.stringify(schema, null, 2)}${instruction ? `\n\nAdditional instruction: ${instruction}` : ''}`;

      const result = await routeCompletion({
        task: 'content-extraction',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: truncated },
        ],
        maxTokens: 4096,
        temperature: 0.1,
      });

      tracker.calls++;
      if (result.usage) {
        tracker.totalInputTokens += result.usage.promptTokens;
        tracker.totalOutputTokens += result.usage.completionTokens;
      }

      const parsed = parseJSON(result.content);

      // Normalize: ensure it has the status wrapper
      let normalized: ExtractResult;
      if (parsed.status === 'error') {
        normalized = { status: 'error', message: parsed.message || 'Extraction failed' };
      } else if (parsed.status === 'success') {
        normalized = { status: 'success', data: parsed.data };
      } else {
        // LLM returned raw data without wrapper — wrap it
        normalized = { status: 'success', data: parsed };
      }

      // Cache the response
      setCachedResponse(cacheKey, normalized, {
        contentPreview: truncated.slice(0, 200),
        schemaPreview: JSON.stringify(schema).slice(0, 200),
        model: result.model,
        inputTokens: result.usage?.promptTokens || 0,
        outputTokens: result.usage?.completionTokens || 0,
      });

      return normalized;
    },
  };

  return { tools, tracker };
}

function parseJSON(text: string): any {
  const cleaned = text.replace(/^```(?:json)?\s*\n?/m, '').replace(/\n?```\s*$/m, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const jsonMatch = cleaned.match(/[\[{][\s\S]*[\]}]/);
    if (jsonMatch) {
      return JSON.parse(jsonMatch[0]);
    }
    throw new Error(`Failed to parse LLM response as JSON: ${cleaned.slice(0, 200)}`);
  }
}
```

## Integration with scriptRunner.ts

```typescript
// In scriptRunner.ts — inject llm + openTab into sandbox:

import { createLLMTools } from './llmTools.js';

// Inside runScript():
const { tools: llmTools, tracker: llmTracker } = createLLMTools(tenantId);

// openTab() creates a new page wrapped with the SAME extension mechanism as the
// main page — all custom page methods (getContent, and any future ones) are applied
// automatically. Sandbox globals like `llm` are already available to all tabs since
// they're not page-specific.
const openPages: Page[] = [];
async function openTab(url?: string): Promise<WrappedPage> {
  const newPage = await context.newPage();
  const wrapped = wrapPage(newPage, customPageMethods); // Same methods as main page
  openPages.push(newPage);
  if (url) {
    await wrapped.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }
  return wrapped;
}
// customPageMethods is defined once and reused for both the main page and openTab().
// When you add new page methods in the future, they're automatically available on tabs.

const sandbox = {
  page: pageWrapper,
  openTab,              // <── NEW: create parallel tabs with getContent()
  console: sandboxConsole,
  getContent,
  llm: llmTools,        // <── { extract: Function }
  setTimeout, clearTimeout,
  URL, JSON, Object, Array, Map, Set, Date, Math, RegExp, Promise,
  // ... existing globals
};

// After script execution, close all opened tabs:
for (const p of openPages) {
  await p.close().catch(() => {});
}

// Return enriched result:
return {
  output,
  error,
  duration,
  llmCalls: llmTracker.calls,
  cacheHits: llmTracker.cacheHits,
  llmTokens: {
    input: llmTracker.totalInputTokens,
    output: llmTracker.totalOutputTokens,
  },
};
```

### `openTab(url?)` — Parallel Tab Support

Strategies can open multiple browser tabs for parallel extraction. Each tab gets the **exact same custom methods** as the main page — `getContent()` and any future page extensions are automatically available. Sandbox globals like `llm` are already shared since they're not page-specific.

```javascript
// Open 5 detail pages in parallel
const tabs = await Promise.all(
  jobLinks.slice(0, 5).map(link => openTab(link.url))
);

// Extract from all tabs in parallel — llm and all page methods work on every tab
const results = await Promise.all(
  tabs.map(async (tab) => {
    const md = await tab.getContent({ format: 'markdown', scope: 'article' });
    const result = await llm.extract(md.content, jobSchema);
    await tab.close();
    return { url: tab.url(), result };
  })
);
```

Tabs are automatically cleaned up when the script finishes, even if the script doesn't close them explicitly.

**Architecture note:** The page wrapping is defined once via a `customPageMethods` map and applied identically to both the main page and any `openTab()` pages. When new page-level tools are added in the future, they work on all tabs automatically — no changes to `openTab()` needed.

## Example Strategies

### All-in-One Extraction
```javascript
const md = await page.getContent({ format: 'markdown', scope: 'article' });
const result = await llm.extract(md.content, {
  type: 'object',
  properties: {
    title: { type: 'string' },
    company: { type: 'string' },
    requirements: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string', description: 'Always exactly 2 paragraphs' },
    tags: { type: 'array', items: { type: 'string' }, description: '5-8 relevant tags' },
  },
  required: ['title'],
});

if (result.status === 'success') {
  items.push(result.data);
} else {
  errors.push({ url: page.url(), source: 'llm.extract', message: result.message });
}
```

### Playwright Handles Simple Fields, LLM Handles the Rest
```javascript
// Playwright for reliable selectors (free, fast)
const title = await page.textContent('h1.job-title');
const location = await page.$eval('.location', el => el.textContent.trim());

// LLM only for what needs intelligence
const md = await page.getContent({ format: 'markdown', scope: '.job-description' });
const result = await llm.extract(md.content, {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '2 paragraph summary' },
    requirements: { type: 'array', items: { type: 'string' } },
    salary: { type: 'string', description: 'Salary range if mentioned' },
    tags: { type: 'array', items: { type: 'string' } },
  },
});

if (result.status === 'success') {
  items.push({ title, location, ...result.data, url: page.url() });
} else {
  errors.push({ url: page.url(), source: 'llm.extract', message: result.message });
}
```

## Cost Analysis

For a typical job scraping run (12 vacancies, 3 listing pages):

| Operation | Count | Model | ~Cost |
|-----------|-------|-------|-------|
| Navigate/click/selectors | ~20 | — | $0 |
| getContent (markdown) | ~15 | — | $0 |
| llm.extract (per job detail) | 12 | GPT-5 Nano | $0.004 |
| llm.extract (cache hits on re-run) | 12 | cache | $0 |
| **First run total** | | | **~$0.004** |
| **Subsequent runs (if pages unchanged)** | | | **~$0** |
