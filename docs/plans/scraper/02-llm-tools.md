# Autonomous Scraper — LLM Tools for Scripts

> Cheap LLM tools injected into the Playwright script sandbox, enabling AI-assisted extraction without expensive reasoning.

---

## Why LLM Tools in Scripts?

Pure CSS selectors break when sites change. Pure LLM reasoning is expensive on every run. The sweet spot: **Playwright handles navigation and DOM access, cheap LLM handles text→structure conversion.**

```
┌─────────────────────────────────────────────────────────┐
│              Generated Playwright Script                 │
│                                                         │
│  // Playwright: navigate + get text (free)              │
│  await page.goto(url);                                  │
│  const markdown = await page.getContent({format:'md'}); │
│                                                         │
│  // LLM: convert text to JSON (cheap, ~$0.0005)        │
│  const data = await llm.extract(markdown, schema);      │
│                                                         │
│  // LLM: add tags (cheap, ~$0.0002)                    │
│  const tags = await llm.generateTags(markdown);         │
│                                                         │
│  // Pure JS: combine and output (free)                  │
│  console.log(JSON.stringify({ ...data, tags }));        │
└─────────────────────────────────────────────────────────┘
```

## Tool Definitions

### `llm.extract(content, schema, instruction?)`

Extract structured data from text content according to a JSON schema.

```typescript
interface ExtractOptions {
  content: string;       // Markdown, HTML, or plain text to extract from
  schema: object;        // JSON Schema describing desired output structure
  instruction?: string;  // Optional additional instruction for the LLM
}

// Returns: parsed JSON matching the schema
```

**Example in generated script:**
```javascript
const markdown = (await page.getContent({ format: 'markdown', scope: 'article' })).content;

const job = await llm.extract(markdown, {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Job title' },
    company: { type: 'string', description: 'Company name' },
    location: { type: 'string', description: 'Job location' },
    salary: { type: 'string', description: 'Salary range if mentioned' },
    type: { type: 'string', enum: ['Full-time', 'Part-time', 'Contract', 'Freelance'] },
    description: { type: 'string', description: 'Job description (first 500 chars)' },
    requirements: {
      type: 'array',
      items: { type: 'string' },
      description: 'List of requirements/qualifications'
    },
    posted_date: { type: 'string', description: 'Date posted (ISO 8601 if possible)' }
  },
  required: ['title']
});
```

**LLM prompt template (system):**
```
You are a data extraction assistant. Extract structured information from the provided text
according to the JSON schema. Return ONLY valid JSON, no explanation.

Schema: {schema}
{instruction ? `Additional instruction: ${instruction}` : ''}
```

**LLM prompt template (user):**
```
Extract data from this content:

{content}
```

**Model**: GPT-5 Nano ($0.05/$0.40 per M tokens) or Haiku ($1.00/$5.00 per M tokens)
**Cost per call**: ~$0.0003–0.001 (typical job listing is ~500–2000 tokens)

### `llm.extractList(content, itemSchema, instruction?)`

Extract a list of items from text (e.g., a listing page with multiple job cards).

```typescript
interface ExtractListOptions {
  content: string;       // Page content with multiple items
  itemSchema: object;    // JSON Schema for each individual item
  instruction?: string;  // Optional context
}

// Returns: array of items matching itemSchema
```

**Example:**
```javascript
const markdown = (await page.getContent({ format: 'markdown', scope: 'full' })).content;

const jobPreviews = await llm.extractList(markdown, {
  type: 'object',
  properties: {
    title: { type: 'string' },
    company: { type: 'string' },
    location: { type: 'string' },
    url: { type: 'string', description: 'Link to the full job posting' }
  }
}, 'Extract all job postings visible on this page');
```

**Why separate from `llm.extract()`**: Listing pages have multiple items. A single `extract()` call with `type: array` works, but `extractList()` provides a cleaner API and better prompting.

### `llm.summarize(content, maxWords?)`

Summarize text content.

```typescript
interface SummarizeOptions {
  content: string;       // Text to summarize
  maxWords?: number;     // Max words in summary (default: 100)
}

// Returns: string summary
```

**Example:**
```javascript
const fullDescription = (await page.getContent({ format: 'markdown' })).content;
const summary = await llm.summarize(fullDescription, 80);
// "Senior React developer role at TechCorp Amsterdam, focusing on building..."
```

**Model**: GPT-5 Nano
**Cost**: ~$0.0002 per call

### `llm.generateTags(content, existingTags?)`

Generate relevant tags/keywords for content.

```typescript
interface GenerateTagsOptions {
  content: string;          // Text to tag
  existingTags?: string[];  // Known tag vocabulary to prefer
}

// Returns: string[] of tags (3-8 tags)
```

**Example:**
```javascript
const tags = await llm.generateTags(jobDescription, [
  'frontend', 'backend', 'fullstack', 'devops', 'data',
  'remote', 'hybrid', 'onsite', 'senior', 'junior', 'mid'
]);
// ["frontend", "senior", "react", "typescript", "amsterdam", "hybrid"]
```

**Model**: GPT-5 Nano
**Cost**: ~$0.0002 per call

### `llm.classify(content, categories, instruction?)`

Classify content into one or more predefined categories.

```typescript
interface ClassifyOptions {
  content: string;         // Text to classify
  categories: string[];    // Available categories
  instruction?: string;    // Additional context
  multi?: boolean;         // Allow multiple categories (default: false)
}

// Returns: string (single) or string[] (multi)
```

**Example:**
```javascript
const department = await llm.classify(jobDescription, [
  'Engineering', 'Design', 'Marketing', 'Sales', 'Operations', 'HR', 'Finance'
]);
// "Engineering"
```

**Model**: GPT-5 Nano
**Cost**: ~$0.0001 per call

## Implementation: `llmTools.ts`

```typescript
/**
 * LLM Tools — Cheap AI-powered text processing tools
 * Injected into the scriptRunner sandbox as the `llm` global.
 * All calls use the cheapest available model (GPT-5 Nano / Haiku).
 */

import { routeCompletion } from './modelRouter.js';
import { createLogger } from './logger.js';

const log = createLogger('LLMTools');

// Track calls per script execution for cost reporting
interface LLMCallTracker {
  calls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

export function createLLMTools(tenantId: string): { tools: LLMToolSet; tracker: LLMCallTracker } {
  const tracker: LLMCallTracker = { calls: 0, totalInputTokens: 0, totalOutputTokens: 0 };

  const tools: LLMToolSet = {
    async extract(content: string, schema: object, instruction?: string): Promise<any> {
      // Truncate content to avoid excessive costs
      const truncated = content.slice(0, 15000);

      const systemPrompt = `You are a data extraction assistant. Extract structured information from the provided text according to the JSON schema. Return ONLY valid JSON, no explanation, no markdown fences.

JSON Schema:
${JSON.stringify(schema, null, 2)}
${instruction ? `\nAdditional instruction: ${instruction}` : ''}`;

      const result = await routeCompletion({
        task: 'content-extraction',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: truncated },
        ],
        maxTokens: 2048,
        temperature: 0.1,
      });

      tracker.calls++;
      if (result.usage) {
        tracker.totalInputTokens += result.usage.promptTokens;
        tracker.totalOutputTokens += result.usage.completionTokens;
      }

      return parseJSON(result.content);
    },

    async extractList(content: string, itemSchema: object, instruction?: string): Promise<any[]> {
      const truncated = content.slice(0, 20000);

      const systemPrompt = `You are a data extraction assistant. Extract ALL items from the provided text as a JSON array. Each item must match the schema below. Return ONLY a valid JSON array, no explanation.

Item schema:
${JSON.stringify(itemSchema, null, 2)}
${instruction ? `\nAdditional instruction: ${instruction}` : ''}`;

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
      return Array.isArray(parsed) ? parsed : [parsed];
    },

    async summarize(content: string, maxWords: number = 100): Promise<string> {
      const truncated = content.slice(0, 10000);

      const result = await routeCompletion({
        task: 'content-extraction',
        messages: [
          { role: 'system', content: `Summarize the following text in at most ${maxWords} words. Return only the summary, no explanation.` },
          { role: 'user', content: truncated },
        ],
        maxTokens: 256,
        temperature: 0.3,
      });

      tracker.calls++;
      if (result.usage) {
        tracker.totalInputTokens += result.usage.promptTokens;
        tracker.totalOutputTokens += result.usage.completionTokens;
      }

      return result.content.trim();
    },

    async generateTags(content: string, existingTags?: string[]): Promise<string[]> {
      const truncated = content.slice(0, 5000);

      let systemPrompt = 'Generate 3-8 relevant tags/keywords for the following content. Return ONLY a JSON array of lowercase strings, no explanation.';
      if (existingTags?.length) {
        systemPrompt += `\n\nPrefer these existing tags when applicable: ${existingTags.join(', ')}`;
      }

      const result = await routeCompletion({
        task: 'classification',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: truncated },
        ],
        maxTokens: 128,
        temperature: 0.3,
      });

      tracker.calls++;
      if (result.usage) {
        tracker.totalInputTokens += result.usage.promptTokens;
        tracker.totalOutputTokens += result.usage.completionTokens;
      }

      const parsed = parseJSON(result.content);
      return Array.isArray(parsed) ? parsed : [];
    },

    async classify(content: string, categories: string[], instruction?: string, multi?: boolean): Promise<string | string[]> {
      const truncated = content.slice(0, 5000);

      const systemPrompt = `Classify the following text into ${multi ? 'one or more of' : 'exactly one of'} these categories: ${categories.join(', ')}.
Return ONLY ${multi ? 'a JSON array of matching categories' : 'the category name as a plain string'}, no explanation.
${instruction ? `\nContext: ${instruction}` : ''}`;

      const result = await routeCompletion({
        task: 'classification',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: truncated },
        ],
        maxTokens: 64,
        temperature: 0.1,
      });

      tracker.calls++;
      if (result.usage) {
        tracker.totalInputTokens += result.usage.promptTokens;
        tracker.totalOutputTokens += result.usage.completionTokens;
      }

      if (multi) {
        const parsed = parseJSON(result.content);
        return Array.isArray(parsed) ? parsed : [result.content.trim()];
      }
      return result.content.trim().replace(/^["']|["']$/g, '');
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

The `llm` tools are injected into the VM sandbox alongside `page`, `console`, etc.

```typescript
// In scriptRunner.ts — modifications needed:

import { createLLMTools } from './llmTools.js';

// Inside runScript():
const { tools: llmTools, tracker: llmTracker } = createLLMTools(tenantId);

const sandbox = {
  page: pageWrapper,
  console: sandboxConsole,
  getContent,
  llm: llmTools,        // <── NEW: inject LLM tools
  setTimeout, clearTimeout,
  URL, JSON, Object, Array, Map, Set, Date, Math, RegExp, Promise,
  // ... existing globals
};

// After script execution:
return {
  output,
  error,
  duration,
  llmCalls: llmTracker.calls,             // NEW
  llmTokens: {                            // NEW
    input: llmTracker.totalInputTokens,
    output: llmTracker.totalOutputTokens,
  },
};
```

## Cost Analysis

For a typical job scraping run (12 vacancies, 3 listing pages):

| Operation | Count | Model | ~Tokens | ~Cost |
|-----------|-------|-------|---------|-------|
| Navigate/click | 18 | — | 0 | $0 |
| getContent (markdown) | 15 | — | 0 | $0 |
| llm.extract (per job) | 12 | GPT-5 Nano | ~1500 in + ~500 out | $0.0033 |
| llm.summarize (per job) | 12 | GPT-5 Nano | ~1000 in + ~100 out | $0.0008 |
| llm.generateTags (per job) | 12 | GPT-5 Nano | ~800 in + ~50 out | $0.0006 |
| **Total per run** | | | | **~$0.005** |

Compare to running the full agent every time: ~$0.10–0.20 per run. That's a **20–40x cost reduction**.

## Prompt Engineering Notes

### Content Truncation Strategy

LLM tools receive page content that may be very large. Truncation limits:

| Tool | Max input chars | Reason |
|------|-----------------|--------|
| `extract` | 15,000 | Single item — full article is rarely >15k |
| `extractList` | 20,000 | Multiple items on listing page |
| `summarize` | 10,000 | Summary doesn't need full text |
| `generateTags` | 5,000 | Tags from key content, not full text |
| `classify` | 5,000 | Classification from key signals |

### JSON Output Reliability

Cheap models sometimes wrap JSON in markdown fences or add explanatory text. The `parseJSON()` helper handles:
1. Strip `\`\`\`json ... \`\`\`` fences
2. Try direct `JSON.parse()`
3. Fall back to regex extraction of `[...]` or `{...}` blocks
4. Throw descriptive error if all fails

### Temperature Settings

- `extract`, `classify`: 0.1 (deterministic, consistent)
- `summarize`, `generateTags`: 0.3 (slight creativity, natural language)
