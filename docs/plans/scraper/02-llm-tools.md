# Autonomous Scraper — LLM Tool: `llm.extract()`

> A single, cached LLM tool injected into the Playwright strategy sandbox. Does everything: extraction, summarization, tagging, classification — all via the schema you pass it.

---

## Why One Tool?

Multiple specialized tools (`llm.summarize()`, `llm.generateTags()`, etc.) add complexity without benefit. A single `llm.extract()` with a flexible schema can do all of it:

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
│  const data = await llm.extract(md.content, {           │
│    title: 'string',                                     │
│    summary: { type: 'string',                           │
│               description: '2 paragraph summary' },     │
│    tags: { type: 'array', items: 'string' },            │
│    requirements: { type: 'array', items: 'string' },    │
│  });                                                    │
│                                                         │
│  // Pure JS: output (free)                              │
│  console.log(JSON.stringify(data));                      │
└─────────────────────────────────────────────────────────┘
```

## `llm.extract(content, schema, instruction?)`

```typescript
interface ExtractCall {
  content: string;       // Markdown, a11y tree, or plain text
  schema: object;        // JSON Schema describing desired output
  instruction?: string;  // Optional additional guidance
}

// Returns: parsed JSON matching the schema
// OR: { _error: true, message: "explanation" } if extraction fails
```

### Return Value: Success or Error

The LLM can **refuse extraction** when it doesn't have the right data. Instead of hallucinating, it returns an error object:

```javascript
// Success case:
const result = await llm.extract(markdown, jobSchema);
// → { title: "Senior Dev", company: "TechCorp", ... }

// Error case (page doesn't contain job data):
const result = await llm.extract(markdown, jobSchema);
// → { _error: true, message: "This page contains a blog post, not a job listing" }
```

The strategy can check for `result._error` and handle it (skip, log, trigger healing). The agent-written validation function also watches for error items in the output.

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
  │ Cache lookup │────>│ Cache HIT    │──> Return cached response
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
  │ cache table  │──> Return fresh response
  └──────────────┘
```

**Cache management** is available via the admin page:
- View all cached entries with content preview, schema, hit count, age
- Delete individual entries
- Clear all cache
- See cache hit rate and cost savings

### LLM Prompt

```
System: You are a data extraction assistant. Extract structured information from the
provided text according to the JSON schema below.

RULES:
- Return ONLY valid JSON matching the schema, no explanation, no markdown fences
- If the text does NOT contain the requested information, return:
  {"_error": true, "message": "brief explanation of why extraction failed"}
- Do not hallucinate or guess missing data — use null for missing optional fields
- Be precise with dates (ISO 8601 when possible)

Schema:
{schema}
{instruction ? `\nAdditional instruction: ${instruction}` : ''}

User: {content}
```

**Model**: GPT-5 Nano ($0.05/$0.40 per M tokens) — cheapest available
**Temperature**: 0.1 (deterministic, consistent)

## Implementation: `llmTools.ts`

```typescript
/**
 * LLM Tools — Single llm.extract() with response caching.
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

export function createLLMTools(tenantId: string): { tools: { extract: Function }; tracker: LLMCallTracker } {
  const tracker: LLMCallTracker = {
    calls: 0,
    cacheHits: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };

  const tools = {
    async extract(content: string, schema: object, instruction?: string): Promise<any> {
      // Truncate to control cost (15k chars ≈ ~4k tokens)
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
- Return ONLY valid JSON matching the schema, no explanation, no markdown fences
- If the text does NOT contain the requested information, return:
  {"_error": true, "message": "brief explanation of why extraction failed"}
- Do not hallucinate or guess missing data — use null for missing optional fields
- Be precise with dates (ISO 8601 when possible)

Schema:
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

      // Cache the response
      setCachedResponse(cacheKey, parsed, {
        contentPreview: truncated.slice(0, 200),
        schemaPreview: JSON.stringify(schema).slice(0, 200),
        model: result.model,
        inputTokens: result.usage?.promptTokens || 0,
        outputTokens: result.usage?.completionTokens || 0,
      });

      return parsed;
    },
  };

  return { tools, tracker };
}

function parseJSON(text: string): any {
  // Strip markdown fences if present
  const cleaned = text.replace(/^```(?:json)?\s*\n?/m, '').replace(/\n?```\s*$/m, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // Try to find JSON in the response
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
// In scriptRunner.ts — inject llm into sandbox:

import { createLLMTools } from './llmTools.js';

// Inside runScript():
const { tools: llmTools, tracker: llmTracker } = createLLMTools(tenantId);

const sandbox = {
  page: pageWrapper,
  console: sandboxConsole,
  getContent,
  llm: llmTools,         // <── Single llm.extract() tool
  setTimeout, clearTimeout,
  URL, JSON, Object, Array, Map, Set, Date, Math, RegExp, Promise,
  // ... existing globals
};

// After script execution, return enriched result:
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

## Example Strategies Using `llm.extract()`

### Extraction + Summary + Tags in One Call
```javascript
const md = await page.getContent({ format: 'markdown', scope: 'article' });
const data = await llm.extract(md.content, {
  type: 'object',
  properties: {
    title: { type: 'string' },
    company: { type: 'string' },
    location: { type: 'string' },
    requirements: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string', description: 'Always exactly 2 paragraphs' },
    tags: { type: 'array', items: { type: 'string' }, description: '5-8 relevant tags' },
  },
  required: ['title'],
});
```

### Simple Extraction Where Playwright Does the Heavy Lifting
```javascript
// Use Playwright for what it's good at (selectors)
const title = await page.textContent('h1.job-title');
const location = await page.$eval('.location', el => el.textContent.trim());

// Use LLM only for what needs intelligence
const md = await page.getContent({ format: 'markdown', scope: '.job-description' });
const extracted = await llm.extract(md.content, {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '2 paragraph summary' },
    requirements: { type: 'array', items: { type: 'string' } },
    salary: { type: 'string', description: 'Salary range if mentioned anywhere' },
    tags: { type: 'array', items: { type: 'string' } },
  },
});

// Combine Playwright + LLM results
items.push({ title, location, ...extracted, url: page.url() });
```

### Handling LLM Errors in Strategy
```javascript
const result = await llm.extract(md.content, jobSchema);
if (result._error) {
  console.log(`Skipping ${url}: ${result.message}`);
  errors.push({ url, error: result.message });
  continue;
}
items.push(result);
```

### Listing Page: URL Pattern Filtering (No LLM)
```javascript
// Agent detected that job links match /vacature/* pattern
const allLinks = await page.evaluate(() =>
  Array.from(document.querySelectorAll('a[href]'))
    .map(a => ({ url: a.href, text: a.textContent?.trim() }))
    .filter(l => /\/vacature\//.test(l.url))
);
// No LLM needed — pure URL pattern matching
```

### Listing Page: LLM Filtering (When Patterns Don't Work)
```javascript
// Page has many mixed links, no clear URL pattern
const md = await page.getContent({ format: 'markdown', scope: 'full' });
const links = await llm.extract(md.content, {
  type: 'object',
  properties: {
    job_links: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          title: { type: 'string' },
        },
      },
      description: 'Only links that point to actual job vacancy pages, not navigation/footer/social links',
    },
  },
});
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

Compare to full agent every time: ~$0.10–0.20 per run. That's a **25–50x cost reduction**, approaching $0 with caching.
