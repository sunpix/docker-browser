# Model Routing & Cost Optimization for FrontBrowser

> Research date: 2026-02-22
> Context: FrontBrowser v3 multi-tenant browser automation platform
> Current state: single-model setup (GPT-4o-mini via `aiService.ts`), OpenAI only

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Model Landscape & Pricing (Feb 2026)](#2-model-landscape--pricing-feb-2026)
3. [Task-Specific Model Assignment](#3-task-specific-model-assignment)
4. [Routing Strategies](#4-routing-strategies)
5. [Implementation Patterns](#5-implementation-patterns)
6. [Cost Optimization Techniques](#6-cost-optimization-techniques)
7. [Recommended Architecture for FrontBrowser](#7-recommended-architecture-for-frontbrowser)
8. [Implementation Roadmap](#8-implementation-roadmap)
9. [Sources](#9-sources)

---

## 1. Executive Summary

FrontBrowser currently uses a single model (`gpt-4o-mini` default, configurable via `AI_MODEL` env var) for all AI tasks -- exclusively script generation in `aiService.ts`. As the platform adds more AI-powered features (content summarization, DOM analysis, error recovery, intent parsing), a one-size-fits-all model is both wasteful and limiting.

**The core insight**: different tasks have wildly different complexity requirements. Routing simple tasks (content extraction, classification) to cheap/fast models and complex tasks (script generation, multi-step planning) to capable models can reduce costs by 60-85% while maintaining or improving quality.

**Key numbers**:
- GPT-5 Nano costs $0.05/$0.40 per MTok -- 50x cheaper than Claude Sonnet on input
- Prompt caching (Claude) reduces repeated context costs by 90%
- Model cascading (try cheap first, escalate on failure) saves 26-70% on code generation
- Batch API processing gives a flat 50% discount (both OpenAI and Anthropic)
- Combined strategies (routing + caching + batching) achieve 40-70% total savings

---

## 2. Model Landscape & Pricing (Feb 2026)

### 2.1 Anthropic Claude Models

All prices per million tokens (MTok).

| Model | Input | Output | Cache Write | Cache Read | Context | Sweet Spot |
|-------|------:|-------:|------------:|-----------:|--------:|------------|
| **Opus 4.6** | $5.00 | $25.00 | $6.25 | $0.50 | 200K | Deep reasoning, complex multi-step planning |
| **Sonnet 4.6** | $3.00 | $15.00 | $3.75 | $0.30 | 200K | Code generation, nuanced analysis |
| **Sonnet 4.5** | $3.00 | $15.00 | $3.75 | $0.30 | 1M | Long-context work (1M window) |
| **Haiku 4.5** | $1.00 | $5.00 | $1.25 | $0.10 | 200K | Fast classification, extraction, summaries |
| **Haiku 3.5** | $0.80 | $4.00 | $1.00 | $0.08 | 200K | Budget tasks, still production-grade |
| **Haiku 3** | $0.25 | $1.25 | — | — | 200K | Ultra-budget, simple classification |

**Notes**:
- Batch API: 50% off all models for async (24-hour window) processing
- Long context (Sonnet 4.5 > 200K tokens): input doubles to $6/MTok, output to $22.50/MTok
- Prompt caching: 5-minute TTL default, 1-hour TTL available at 2x write cost
- Cache reads at 10% of base input price (90% savings on repeated prompts)

### 2.2 OpenAI Models

| Model | Input | Output | Cached Input | Context | Sweet Spot |
|-------|------:|-------:|-------------:|--------:|------------|
| **GPT-5** | $1.25 | $10.00 | $0.125 | 400K | Frontier reasoning, complex planning |
| **GPT-5 Mini** | $0.25 | $2.00 | $0.025 | 400K | Balanced cost/capability, code gen |
| **GPT-5 Nano** | $0.05 | $0.40 | $0.005 | 400K | Summarization, classification, extraction |
| **GPT-4o** | $2.50 | $10.00 | $1.25 | 128K | General-purpose, vision tasks |
| **GPT-4o-mini** | $0.15 | $0.60 | $0.075 | 128K | Fast/cheap tasks (current FrontBrowser default) |

**Notes**:
- Semantic caching: 90% discount on cached input tokens (automatic)
- GPT-5 Nano at $0.05/MTok input is the cheapest capable model available
- GPT-5 supports text + vision input natively

### 2.3 Open Source / Self-Hosted Options

| Model | Params (Active) | API Price* | Self-Host VRAM | Sweet Spot |
|-------|---------------:|----------:|--------------:|------------|
| **DeepSeek V3** | 671B (37B active) | $0.14/$0.28 | 80GB+ (quantized) | Code gen, reasoning at rock-bottom price |
| **DeepSeek R1** | — | $0.55/$2.19 | — | Deep reasoning tasks |
| **Llama 4 Maverick** | 400B | $0.27/$0.85 | 80GB+ | General purpose, 1M context |
| **Qwen 3 (4B-72B)** | 4B-72B | $0.30/$0.80 | 8-48GB | Multilingual, code, small-model tasks |
| **Mistral Large** | — | ~$2/$6 | 80GB+ | European compliance, multilingual |

*API prices via hosted providers (DeepInfra, Together, Fireworks). Self-hosting breaks even at ~5-10M tokens/month for premium APIs, ~50-100M for budget APIs.

### 2.4 Cost Comparison: 1M Requests Scenario

Assuming average 500 input + 200 output tokens per request:

| Model | Cost per 1M Requests | Relative Cost |
|-------|---------------------:|--------------:|
| GPT-5 Nano | $0.105 | 1x (baseline) |
| GPT-4o-mini | $0.195 | 1.9x |
| Haiku 4.5 | $1.50 | 14x |
| GPT-5 Mini | $0.525 | 5x |
| Sonnet 4.6 | $4.50 | 43x |
| GPT-5 | $1.625 | 15x |
| Opus 4.6 | $7.50 | 71x |

This table makes the case for routing clear -- using Opus for everything costs 71x more than using GPT-5 Nano for everything. Intelligent routing captures the quality of Opus where needed at a fraction of the cost.

---

## 3. Task-Specific Model Assignment

### 3.1 FrontBrowser Task Inventory

Every AI-powered task in FrontBrowser maps to a complexity tier:

#### Tier 1: Simple (cheap/fast model)
- **Content summarization**: Reduce extracted markdown to key points
- **Format conversion**: HTML to structured JSON
- **Link classification**: Categorize extracted links by type/relevance
- **Cookie consent detection**: Identify consent dialogs from DOM snippets
- **Session naming**: Generate human-readable session labels
- **Error classification**: Categorize browser errors (network, auth, timeout, etc.)

Best models: GPT-5 Nano ($0.05/$0.40), GPT-4o-mini ($0.15/$0.60), Haiku 3.5 ($0.80/$4.00)

#### Tier 2: Medium (balanced model)
- **Script generation** (simple): Generate straightforward Playwright scripts from natural language
- **Content extraction with analysis**: Extract + interpret page content
- **DOM element selection**: Find the right CSS/XPath selector from page structure
- **Error analysis with retry strategy**: Diagnose failures and suggest fixes
- **Intent parsing**: Understand complex user requests for the script runner

Best models: GPT-5 Mini ($0.25/$2.00), GPT-4o-mini ($0.15/$0.60), Haiku 4.5 ($1.00/$5.00)

#### Tier 3: Complex (capable model)
- **Script generation** (complex): Multi-step workflows, error handling, data extraction pipelines
- **Multi-page planning**: Plan navigation across multiple pages to achieve a goal
- **Script debugging**: Analyze failed scripts with error context and fix them
- **Accessibility tree analysis**: Interpret complex AT structures for element interaction

Best models: Sonnet 4.6 ($3.00/$15.00), GPT-5 ($1.25/$10.00), GPT-5 Mini ($0.25/$2.00)

#### Tier 4: Frontier (most capable model, rarely needed)
- **Complex multi-step autonomous agents**: Plan and execute long-running browser tasks
- **Novel problem solving**: Tasks with no clear pattern or precedent
- **Code architecture decisions**: Designing script structures for complex scraping workflows

Best models: Opus 4.6 ($5.00/$25.00), GPT-5 ($1.25/$10.00)

### 3.2 Current FrontBrowser AI Usage vs. Opportunity

**Currently implemented** (in `aiService.ts`):
- Script generation via OpenAI (`gpt-4o-mini` default) -- single endpoint, single model

**Opportunities for model-routed AI**:
| Feature | Current | With Routing | Model Tier |
|---------|---------|-------------|-----------|
| Script generation | GPT-4o-mini (all) | Complex -> Sonnet/GPT-5, Simple -> GPT-5 Mini | 2-3 |
| Content summarization | None (raw extraction) | GPT-5 Nano post-processing | 1 |
| AI-powered `/get/content` | None | GPT-5 Nano for format=summary | 1 |
| DOM selector finding | None (manual selectors) | Haiku 4.5 from accessibility tree | 2 |
| Script error recovery | None (fail + report) | Analyze error, suggest fix | 2-3 |
| Intent understanding | None (raw prompt to codegen) | Parse intent, then route to appropriate generator | 1-2 |
| Cookie consent handling | Rule-based (`cookieConsent.ts`) | Fallback to AI when rules fail | 1 |

---

## 4. Routing Strategies

### 4.1 Static Task-Based Routing (Simplest)

Map each API endpoint / function to a predetermined model. No runtime analysis needed.

```
/run (script generation)     -> GPT-5 Mini (default), GPT-5 (if complex flag set)
/get/content?format=summary  -> GPT-5 Nano
/ai/selector                 -> Haiku 4.5
/ai/fix-script               -> Sonnet 4.6
cookie consent fallback      -> GPT-5 Nano
```

**Pros**: Zero overhead, predictable costs, easy to implement
**Cons**: Over-provisions simple script requests, under-provisions complex ones

### 4.2 Complexity-Based Routing (Recommended)

Analyze the incoming prompt/task to estimate complexity before selecting a model.

**Complexity signals for browser automation tasks**:

| Signal | Weight | Example |
|--------|--------|---------|
| Prompt length | Low | Long prompts may describe complex workflows |
| Cognitive verbs | Medium | "analyze", "compare", "architect" = complex; "click", "navigate" = simple |
| Multi-step indicators | High | "then", "after that", "for each", "loop" = multi-step |
| Error context present | High | Retry/debug scenarios need stronger reasoning |
| Selector complexity | Medium | CSS vs XPath vs accessibility queries |
| Data extraction scope | Medium | Single field vs structured data vs transformation |
| Code length (for edits) | Medium | Existing scripts > 50 lines need stronger model |

**Decision flow**:
```
prompt -> extract features -> score complexity (0-1) -> select model

Score < 0.3  -> Tier 1 (GPT-5 Nano / Haiku 3.5)
Score 0.3-0.6 -> Tier 2 (GPT-5 Mini / Haiku 4.5)
Score 0.6-0.8 -> Tier 3 (Sonnet 4.6 / GPT-5)
Score > 0.8  -> Tier 4 (Opus 4.6)
```

### 4.3 Cascading (Try Cheap, Escalate on Failure)

Send the request to a cheap model first. If the response fails validation (syntax errors, incomplete output, low confidence), escalate to a more capable model.

```
Request -> GPT-5 Mini -> validate output
  |                          |
  |                     pass -> return result
  |                     fail -> Sonnet 4.6 -> validate output
  |                                              |
  |                                         pass -> return result
  |                                         fail -> Opus 4.6 -> return result
```

**For script generation specifically**:
1. Generate with GPT-5 Mini
2. Syntax-check the output (parse as JavaScript AST)
3. Optionally dry-run in a sandboxed VM
4. If errors, escalate to Sonnet 4.6 with the error context

Research shows this approach saves 26-70% on code generation costs while maintaining accuracy.

### 4.4 Confidence-Based Routing

Use the model's own confidence signals to decide whether to escalate:

- **Token-level entropy**: High uncertainty in output tokens suggests the task is too hard
- **Self-assessment prompting**: Ask the model "rate your confidence 1-10" at the end
- **Output validation**: Check for hedging language ("I think", "might", "not sure")
- **Consistency check**: Run the same prompt 2-3x at temperature > 0; inconsistent results = escalate

### 4.5 Hybrid Routing (Best for FrontBrowser)

Combine static + complexity-based + cascading:

1. **Static**: Route by endpoint type (content extraction always starts at Tier 1)
2. **Complexity**: Within script generation, analyze the prompt to pick initial tier
3. **Cascade**: If the chosen tier fails validation, escalate one tier up

---

## 5. Implementation Patterns

### 5.1 Model Abstraction Layer

A provider-agnostic interface that FrontBrowser services call instead of OpenAI directly.

```typescript
// services/modelRouter.ts

interface ModelConfig {
  provider: 'openai' | 'anthropic' | 'deepseek';
  model: string;
  maxTokens: number;
  costPerMTokInput: number;
  costPerMTokOutput: number;
}

interface RoutingResult {
  config: ModelConfig;
  tier: 1 | 2 | 3 | 4;
  reason: string;
}

// Model registry -- all available models with their capabilities
const MODELS: Record<string, ModelConfig> = {
  'nano': {
    provider: 'openai',
    model: 'gpt-5-nano',
    maxTokens: 1024,
    costPerMTokInput: 0.05,
    costPerMTokOutput: 0.40,
  },
  'mini': {
    provider: 'openai',
    model: 'gpt-5-mini',
    maxTokens: 2048,
    costPerMTokInput: 0.25,
    costPerMTokOutput: 2.00,
  },
  'standard': {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6-20260217',
    maxTokens: 4096,
    costPerMTokInput: 3.00,
    costPerMTokOutput: 15.00,
  },
  'frontier': {
    provider: 'anthropic',
    model: 'claude-opus-4-6-20260204',
    maxTokens: 4096,
    costPerMTokInput: 5.00,
    costPerMTokOutput: 25.00,
  },
};

// Task type determines the starting tier
const TASK_TIERS: Record<string, keyof typeof MODELS> = {
  'content-summary':    'nano',
  'content-extraction': 'nano',
  'classification':     'nano',
  'cookie-consent':     'nano',
  'selector-finding':   'mini',
  'intent-parsing':     'mini',
  'script-simple':      'mini',
  'script-complex':     'standard',
  'script-debug':       'standard',
  'autonomous-agent':   'frontier',
};
```

### 5.2 Complexity Scorer

Lightweight prompt analysis (no LLM call needed -- runs in <1ms):

```typescript
// services/complexityScorer.ts

interface ComplexityFeatures {
  promptLength: number;        // character count
  wordCount: number;
  sentenceCount: number;
  hasMultiStep: boolean;       // "then", "after", "next", "loop", "for each"
  hasCognitiveVerbs: boolean;  // "analyze", "compare", "synthesize", "architect"
  hasCodeContext: boolean;     // existing code provided for modification
  codeLineCount: number;       // lines in existing code
  hasErrorContext: boolean;    // error messages, stack traces
  hasDataExtraction: boolean;  // "extract", "scrape", "collect", "gather"
  hasNavigation: boolean;      // "go to", "navigate", "click", "open"
}

const MULTI_STEP_PATTERNS = /\b(then|after that|next|for each|loop|iterate|repeat|step \d|finally|first.*then)\b/i;
const COGNITIVE_VERBS = /\b(analyze|evaluate|synthesize|compare|architect|design|optimize|debug|diagnose|refactor)\b/i;
const DATA_EXTRACTION = /\b(extract|scrape|collect|gather|parse|transform|structure|map)\b/i;
const SIMPLE_NAVIGATION = /\b(go to|navigate|click|open|visit|type|fill|press|scroll|wait)\b/i;

function scoreComplexity(prompt: string, existingCode?: string): number {
  const features: ComplexityFeatures = {
    promptLength: prompt.length,
    wordCount: prompt.split(/\s+/).length,
    sentenceCount: prompt.split(/[.!?]+/).length,
    hasMultiStep: MULTI_STEP_PATTERNS.test(prompt),
    hasCognitiveVerbs: COGNITIVE_VERBS.test(prompt),
    hasCodeContext: !!existingCode,
    codeLineCount: existingCode ? existingCode.split('\n').length : 0,
    hasErrorContext: /error|exception|failed|crash|timeout|stack/i.test(prompt),
    hasDataExtraction: DATA_EXTRACTION.test(prompt),
    hasNavigation: SIMPLE_NAVIGATION.test(prompt),
  };

  let score = 0;

  // Base complexity from prompt size
  if (features.wordCount > 100) score += 0.15;
  else if (features.wordCount > 50) score += 0.08;

  // Multi-step workflows are inherently complex
  if (features.hasMultiStep) score += 0.25;

  // Cognitive verbs indicate analytical tasks
  if (features.hasCognitiveVerbs) score += 0.20;

  // Existing code context adds complexity (modification is harder than creation)
  if (features.hasCodeContext) {
    score += 0.10;
    if (features.codeLineCount > 50) score += 0.15;
    else if (features.codeLineCount > 20) score += 0.08;
  }

  // Error context means debugging -- needs stronger reasoning
  if (features.hasErrorContext) score += 0.20;

  // Pure data extraction can use simpler models
  if (features.hasDataExtraction && !features.hasMultiStep) score -= 0.10;

  // Simple navigation is easy
  if (features.hasNavigation && !features.hasMultiStep && !features.hasCognitiveVerbs) {
    score -= 0.15;
  }

  return Math.max(0, Math.min(1, score));
}

function selectTier(score: number): 'nano' | 'mini' | 'standard' | 'frontier' {
  if (score < 0.25) return 'nano';
  if (score < 0.50) return 'mini';
  if (score < 0.75) return 'standard';
  return 'frontier';
}
```

### 5.3 Provider Abstraction (Multi-Provider Support)

Extend `aiService.ts` to support both OpenAI and Anthropic:

```typescript
// services/aiProvider.ts

interface CompletionRequest {
  model: string;
  provider: 'openai' | 'anthropic';
  systemPrompt: string;
  messages: Array<{ role: string; content: string }>;
  maxTokens: number;
  temperature?: number;
}

interface CompletionResponse {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cached: boolean;
  costEstimate: number;
}

async function complete(req: CompletionRequest): Promise<CompletionResponse> {
  switch (req.provider) {
    case 'openai':
      return completeOpenAI(req);
    case 'anthropic':
      return completeAnthropic(req);
    default:
      throw new Error(`Unknown provider: ${req.provider}`);
  }
}

async function completeOpenAI(req: CompletionRequest): Promise<CompletionResponse> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: req.model,
      messages: [
        { role: 'system', content: req.systemPrompt },
        ...req.messages,
      ],
      max_completion_tokens: req.maxTokens,
      temperature: req.temperature ?? 0.2,
    }),
  });
  const data = await res.json();
  const usage = data.usage || {};
  return {
    content: data.choices?.[0]?.message?.content || '',
    model: req.model,
    inputTokens: usage.prompt_tokens || 0,
    outputTokens: usage.completion_tokens || 0,
    cached: (usage.prompt_tokens_details?.cached_tokens || 0) > 0,
    costEstimate: estimateCost(req.model, usage.prompt_tokens, usage.completion_tokens),
  };
}

async function completeAnthropic(req: CompletionRequest): Promise<CompletionResponse> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY || '',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: req.model,
      system: req.systemPrompt,
      messages: req.messages.map(m => ({
        role: m.role === 'system' ? 'user' : m.role,
        content: m.content,
      })),
      max_tokens: req.maxTokens,
      temperature: req.temperature ?? 0.2,
    }),
  });
  const data = await res.json();
  const usage = data.usage || {};
  return {
    content: data.content?.[0]?.text || '',
    model: req.model,
    inputTokens: usage.input_tokens || 0,
    outputTokens: usage.output_tokens || 0,
    cached: (usage.cache_read_input_tokens || 0) > 0,
    costEstimate: estimateCost(req.model, usage.input_tokens, usage.output_tokens),
  };
}
```

### 5.4 Vercel AI SDK Approach (Alternative)

The Vercel AI SDK (v6) provides a cleaner abstraction via its AI Gateway:

```typescript
import { generateText } from 'ai';

// Model specified as a simple string -- provider resolved automatically
const result = await generateText({
  model: 'anthropic/claude-haiku-4-5-20241022',
  prompt: 'Summarize this content...',
});

// Switch models by changing a string -- no code changes needed
const result2 = await generateText({
  model: 'openai/gpt-5-nano',
  prompt: 'Summarize this content...',
});
```

The SDK's `prepareStep` function enables dynamic model switching within agentic loops:

```typescript
import { generateText } from 'ai';

const result = await generateText({
  model: 'openai/gpt-5-mini',   // default model
  tools: { /* ... */ },
  prepareStep: async ({ previousSteps }) => {
    // Switch to a stronger model if the task escalated
    const lastStep = previousSteps[previousSteps.length - 1];
    if (lastStep?.error || lastStep?.toolResults?.some(r => r.failed)) {
      return { model: 'anthropic/claude-sonnet-4-6-20260217' };
    }
    return {};  // keep current model
  },
});
```

**Trade-off**: Vercel AI SDK adds a dependency but provides model switching, streaming, tool calling, and agent loop primitives out of the box. For FrontBrowser's current scope (raw `fetch()` calls), the lightweight custom approach in 5.3 is sufficient. Consider migrating to Vercel AI SDK when adding full agent capabilities.

### 5.5 Cascade Implementation

```typescript
// services/cascadeRunner.ts

interface CascadeConfig {
  tiers: Array<{
    model: ModelConfig;
    validate: (output: string) => boolean | Promise<boolean>;
  }>;
  maxAttempts?: number;
}

async function runCascade(
  prompt: string,
  systemPrompt: string,
  cascade: CascadeConfig,
): Promise<CompletionResponse> {
  for (const tier of cascade.tiers) {
    const response = await complete({
      model: tier.model.model,
      provider: tier.model.provider,
      systemPrompt,
      messages: [{ role: 'user', content: prompt }],
      maxTokens: tier.model.maxTokens,
    });

    const isValid = await tier.validate(response.content);
    if (isValid) return response;

    // Add error context for the next tier
    prompt = `Previous attempt failed validation.\n\nOriginal request: ${prompt}\n\nFailed output:\n${response.content}\n\nPlease try again with a correct response.`;
  }

  throw new Error('All cascade tiers failed');
}

// Usage for script generation:
const scriptCascade: CascadeConfig = {
  tiers: [
    {
      model: MODELS.mini,
      validate: (code) => {
        try {
          // Check if it parses as valid JavaScript
          new Function(code);
          return true;
        } catch {
          return false;
        }
      },
    },
    {
      model: MODELS.standard,
      validate: (code) => {
        try {
          new Function(code);
          return true;
        } catch {
          return false;
        }
      },
    },
    {
      model: MODELS.frontier,
      validate: () => true,  // Accept whatever the frontier model produces
    },
  ],
};
```

---

## 6. Cost Optimization Techniques

### 6.1 Prompt Caching (Highest Impact)

**Claude prompt caching** saves the most money for FrontBrowser because the system prompt in `aiService.ts` is 58 lines of constant text sent with every request.

| Scenario | Without Caching | With Caching | Savings |
|----------|---------------:|-------------:|--------:|
| System prompt (~1500 tokens) x 100 requests/day on Sonnet | $0.45/day | $0.09/day | 80% |
| System prompt x 1000 requests/day on Sonnet | $4.50/day | $0.90/day | 80% |

**Implementation**: Add `cache_control` to system prompt in Anthropic API calls:

```typescript
// Anthropic-specific: mark system prompt as cacheable
body: JSON.stringify({
  model: 'claude-sonnet-4-6-20260217',
  system: [{
    type: 'text',
    text: SYSTEM_PROMPT,
    cache_control: { type: 'ephemeral' },  // 5-minute TTL
  }],
  messages,
  max_tokens: 4096,
});
```

**OpenAI automatic caching**: OpenAI automatically caches identical prompt prefixes -- no code changes needed. Cached input tokens are charged at 10% of the regular rate.

### 6.2 Structured Output (Reduce Token Waste)

Request JSON output instead of natural language where possible. JSON uses ~40% fewer tokens for equivalent information.

```typescript
// Instead of: "Please describe the page content"
// Use:
const response = await complete({
  model: 'gpt-5-nano',
  systemPrompt: 'Extract page data as JSON. Schema: { title, summary, links: [{ url, text }], mainTopic }',
  messages: [{ role: 'user', content: pageMarkdown }],
  maxTokens: 512,
  // OpenAI supports response_format: { type: 'json_object' }
});
```

### 6.3 Context Window Management

Minimize input tokens by sending only what the model needs:

| Task | What to Include | What to Exclude |
|------|----------------|----------------|
| Script generation | System prompt + user request + (optional) current code | Full page HTML |
| Content summary | Extracted markdown (not raw HTML) | Navigation, ads, scripts |
| DOM selector finding | Accessibility tree snippet (not full DOM) | CSS, JavaScript, images |
| Error analysis | Error message + relevant code section | Full script + full page content |

**For content extraction**: The `contentExtractor.ts` already uses Defuddle to strip boilerplate. Feed the cleaned markdown to the model, not raw HTML. This alone can reduce input tokens by 80%.

### 6.4 Batch API Processing

For non-interactive tasks (nightly reports, bulk content processing), use the Batch API for 50% savings:

- OpenAI Batch API: submit JSONL files, results within 24 hours
- Anthropic Batch API: same concept, 50% discount on all models

Applicable FrontBrowser scenarios:
- Bulk content summarization for multiple URLs
- Pre-generating script templates from common patterns
- Re-processing failed extractions in batch

### 6.5 Response Token Budgeting

Set `max_tokens` appropriately per task type to prevent runaway costs:

| Task | Recommended max_tokens |
|------|----------------------:|
| Classification/labeling | 64 |
| Content summary | 256-512 |
| Selector finding | 128 |
| Simple script | 1024 |
| Complex script | 2048-4096 |
| Multi-step planning | 4096 |

### 6.6 Request Deduplication

Cache AI responses for identical inputs (tenant-scoped):

```typescript
// Simple in-memory cache with TTL
const responseCache = new Map<string, { result: string; expires: number }>();

async function cachedComplete(key: string, fn: () => Promise<string>, ttlMs = 300000) {
  const cached = responseCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;

  const result = await fn();
  responseCache.set(key, { result, expires: Date.now() + ttlMs });
  return result;
}

// Usage: cache content summaries by URL + content hash
const summary = await cachedComplete(
  `summary:${urlHash}:${contentHash}`,
  () => summarizeContent(markdown),
  600000,  // 10 minute TTL
);
```

### 6.7 Cost Tracking & Alerting

Track per-tenant, per-task-type costs to identify optimization opportunities:

```typescript
interface CostEvent {
  tenantId: string;
  taskType: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  timestamp: number;
  cached: boolean;
}

// Log to SQLite (already used for keyStore and sessionStore)
function logCostEvent(event: CostEvent): void {
  db.prepare(`
    INSERT INTO ai_costs (tenant_id, task_type, model, input_tokens, output_tokens, cost, cached, ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.tenantId, event.taskType, event.model,
    event.inputTokens, event.outputTokens, event.estimatedCost,
    event.cached ? 1 : 0, event.timestamp,
  );
}
```

---

## 7. Recommended Architecture for FrontBrowser

### 7.1 Phase 1: Multi-Provider Support (Low Effort, High Impact)

Refactor `aiService.ts` to support multiple providers and task-specific model selection:

```
                        +-----------------+
  /run (script gen) --> | modelRouter.ts  | --> complexity scorer --> model selection
  /get/content -------> |                 |     (static + score)     |
  /ai/selector -------> +-----------------+                          |
                              |                                      |
                    +---------+---------+                             |
                    |                   |                             |
              aiProvider.ts       aiProvider.ts                       |
              (OpenAI)            (Anthropic)                         |
                    |                   |                             |
              GPT-5 Nano          Haiku 4.5                          |
              GPT-5 Mini          Sonnet 4.6                         |
              GPT-5               Opus 4.6                           |
```

**Configuration** (extend existing `config.ts`):

```typescript
// Add to .env
ANTHROPIC_API_KEY=sk-ant-...
AI_SCRIPT_MODEL=gpt-5-mini          // default for script generation
AI_CONTENT_MODEL=gpt-5-nano         // default for content tasks
AI_COMPLEX_MODEL=claude-sonnet-4-6  // for complex/escalated tasks
AI_ROUTING=auto                     // auto | static | cascade
```

### 7.2 Phase 2: Task-Specific Routing (Medium Effort)

Add the complexity scorer and cascade runner. Each AI-capable endpoint specifies its task type, and the router selects the appropriate model:

```typescript
// In cdpProxy.ts route handler:
app.post('/run', async (req, res) => {
  const { code, prompt } = req.body;
  if (prompt && !code) {
    // AI script generation -- route through model router
    const generated = await modelRouter.generate({
      taskType: 'script-generation',
      prompt,
      existingCode: code,
      tenantId: req.tenantId,
    });
    // ... run the generated script
  }
});

app.get('/get/content', async (req, res) => {
  const { format, url } = req.query;
  if (format === 'summary') {
    // Route to cheap model for summarization
    const result = await modelRouter.generate({
      taskType: 'content-summary',
      prompt: extractedMarkdown,
      tenantId: req.tenantId,
    });
  }
});
```

### 7.3 Phase 3: Full Agent Capabilities (Higher Effort)

If FrontBrowser evolves toward autonomous browser agents, consider:

- **Vercel AI SDK** for agent loop primitives (`generateText`, `streamText`, tools, `prepareStep`)
- **MCP (Model Context Protocol)** for standardized tool interfaces
- **Per-step model switching**: Use cheap model for navigation steps, expensive model for planning steps
- **Token budget per agent run**: Set a total token/cost budget per autonomous task

### 7.4 Recommended Default Model Assignments

| Task | Primary Model | Fallback Model | Est. Cost/1K Requests |
|------|--------------|---------------|---------------------:|
| Script gen (simple) | GPT-5 Mini | Sonnet 4.6 | $0.52 |
| Script gen (complex) | Sonnet 4.6 | Opus 4.6 | $4.50 |
| Content summary | GPT-5 Nano | Haiku 4.5 | $0.09 |
| DOM selector finding | Haiku 4.5 | Sonnet 4.6 | $1.50 |
| Error analysis | GPT-5 Mini | Sonnet 4.6 | $0.52 |
| Intent parsing | GPT-5 Nano | GPT-5 Mini | $0.09 |
| Cookie consent AI | GPT-5 Nano | — | $0.02 |

### 7.5 Projected Cost Savings

Assuming 10,000 AI requests/month with the current single-model approach (all GPT-4o-mini):

| Strategy | Monthly Cost | Savings vs. Baseline |
|----------|------------:|-----------:|
| All GPT-4o-mini (current) | $1.95 | — |
| All GPT-5 Mini | $5.25 | -169% (more expensive) |
| All Sonnet 4.6 | $45.00 | -2,208% |
| **Routed (60% nano, 30% mini, 10% sonnet)** | **$1.89** | **3%** |
| **Routed + caching** | **$0.95** | **51%** |
| **Routed + caching + batching (non-interactive)** | **$0.68** | **65%** |

The real value of routing is not just cost savings at current volume -- it is about being able to use powerful models (Sonnet, Opus) for tasks that need them without the cost exploding. Routing lets you add Sonnet-quality script debugging and Opus-quality planning while keeping average costs near the GPT-4o-mini baseline.

---

## 8. Implementation Roadmap

### Phase 1: Foundation (1-2 days)
1. Create `services/aiProvider.ts` -- multi-provider abstraction over OpenAI + Anthropic APIs
2. Create `services/modelRouter.ts` -- model registry + static task-based routing
3. Add `ANTHROPIC_API_KEY` to `.env` and `config.ts`
4. Refactor `aiService.ts` to use `aiProvider.ts` instead of raw `fetch()`
5. Add response token tracking (log to SQLite)

### Phase 2: Smart Routing (2-3 days)
1. Create `services/complexityScorer.ts` -- prompt analysis for script generation
2. Implement cascade runner for script generation (Mini -> Sonnet -> Opus)
3. Add `format=summary` to `/get/content` endpoint (routed to GPT-5 Nano)
4. Implement prompt caching for Anthropic calls (system prompt caching)
5. Add cost tracking per tenant + admin endpoint to view costs

### Phase 3: Extended AI Features (3-5 days)
1. AI-powered DOM selector finding from accessibility tree
2. AI-powered script error analysis and fix suggestions
3. AI-powered intent parsing (natural language -> structured task)
4. Response caching for content summaries (by URL + content hash)
5. Admin dashboard: cost breakdown by model, task type, tenant

### Phase 4: Agent Architecture (future)
1. Evaluate Vercel AI SDK for agent loop support
2. Implement per-step model switching in autonomous browser tasks
3. Add MCP tool interfaces for browser actions
4. Token budget system per autonomous agent run
5. A/B testing framework for model routing decisions

---

## 9. Sources

### Model Routing & Multi-Agent Architecture
- [Ultimate Guide to AI Agent Routing (2026) -- Botpress](https://botpress.com/blog/ai-agent-routing)
- [The Future of AI is Model Routing -- IDC](https://blogs.idc.com/2025/11/17/the-future-of-ai-is-model-routing/)
- [Multi-LLM Routing Strategies for Generative AI -- AWS](https://aws.amazon.com/blogs/machine-learning/multi-llm-routing-strategies-for-generative-ai-applications-on-aws/)
- [LLM Model Routing: Cut Costs 85% -- Burnwise](https://www.burnwise.io/blog/llm-model-routing-guide)
- [NVIDIA AI Blueprint for Cost-Efficient LLM Routing](https://developer.nvidia.com/blog/deploying-the-nvidia-ai-blueprint-for-cost-efficient-llm-routing/)

### Model Pricing & Comparison
- [Anthropic Claude API Pricing 2026 -- MetaCTO](https://www.metacto.com/blogs/anthropic-api-pricing-a-full-breakdown-of-costs-and-integration)
- [Claude API Pricing Guide 2026 -- AI Free API](https://www.aifreeapi.com/en/posts/claude-api-pricing-per-million-tokens)
- [OpenAI Pricing in 2026 -- Finout](https://www.finout.io/blog/openai-pricing-in-2026)
- [GPT-5 Nano Pricing -- pricepertoken.com](https://pricepertoken.com/pricing-page/model/openai-gpt-5-nano)
- [LLM API Pricing Comparison 2025 -- IntuitionLabs](https://intuitionlabs.ai/articles/llm-api-pricing-comparison-2025)
- [Claude Opus 4.6 Pricing Guide 2026 -- LaoZhang AI Blog](https://blog.laozhang.ai/en/posts/claude-opus-4-6-pricing-subscription-guide)
- [Introducing Claude Sonnet 4.6 -- Anthropic](https://www.anthropic.com/news/claude-sonnet-4-6)

### Cost Optimization
- [Prompt Caching -- Claude API Docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [Prompt Caching: From $720 to $72 Monthly -- Medium](https://medium.com/@labeveryday/prompt-caching-is-a-must-how-i-went-from-spending-720-to-72-monthly-on-api-costs-3086f3635d63)
- [Managing and Reducing AI Agent Costs -- Brenndoerfer](https://mbrenndoerfer.com/writing/managing-reducing-ai-agent-costs-optimization-strategies)
- [LLM Cost Optimization Guide 2025 -- FutureAGI](https://futureagi.com/blogs/llm-cost-optimization-2025)
- [Cost Optimization -- OpenAI API Docs](https://platform.openai.com/docs/guides/cost-optimization)
- [Top 10 Methods to Reduce LLM Costs -- DataCamp](https://www.datacamp.com/blog/ai-cost-optimization)
- [LLM Cost Optimization: Reduce by 80% -- Koombea](https://ai.koombea.com/blog/llm-cost-optimization)

### Routing Implementation
- [llm-router-ts -- TypeScript LLM Router (GitHub)](https://github.com/davehague/llm-router-ts)
- [Mastra Model Router: 600+ Models, One API](https://mastra.ai/blog/model-router)
- [LLMRouter: Open-Source Library (GitHub)](https://github.com/ulab-uiuc/LLMRouter)
- [Azure AI Foundry Model Router -- Microsoft](https://techcommunity.microsoft.com/blog/azuredevcommunityblog/adaptive-model-selection-in-typescript-with-the-model-router/4465192)
- [LLM-Based Prompt Routing -- EmergentMind](https://www.emergentmind.com/topics/llm-based-prompt-routing)

### Model Cascading
- [Model Cascading for Code -- arXiv](https://arxiv.org/abs/2405.15842)
- [Speculative Cascades -- Google Research](https://research.google/blog/speculative-cascades-a-hybrid-approach-for-smarter-faster-llm-inference/)
- [A Unified Approach to Routing and Cascading -- ETH Zurich](https://files.sri.inf.ethz.ch/website/papers/dekoninck2024cascaderouting.pdf)

### Vercel AI SDK
- [AI SDK Introduction -- Vercel](https://ai-sdk.dev/docs/introduction)
- [AI SDK 6 -- Vercel](https://vercel.com/blog/ai-sdk-6)
- [Dynamic Model Usage with AI SDK -- Vercel Templates](https://vercel.com/templates/next.js/ai-sdk-feature-flags-edge-config)
- [Vercel AI Gateway](https://vercel.com/blog/ai-gateway)

### Open Source Models
- [Top 10 Open-Source LLMs 2025 -- Hugging Face](https://huggingface.co/blog/daya-shankar/open-source-llms)
- [DeepSeek Low Inference Cost Explained -- IntuitionLabs](https://intuitionlabs.ai/articles/deepseek-inference-cost-explained)
- [Self-Hosting AI Models vs API Pricing 2026 -- AI Pricing Master](https://www.aipricingmaster.com/blog/self-hosting-ai-models-cost-vs-api)

### Browser Automation + AI
- [11 Best AI Browser Agents 2026 -- Firecrawl](https://www.firecrawl.dev/blog/best-browser-agents)
- [Claude for Web Scraping -- Decodo](https://decodo.com/blog/claude-web-scraping)
- [Claude Haiku 4.5 Deep Dive -- Caylent](https://caylent.com/blog/claude-haiku-4-5-deep-dive-cost-capabilities-and-the-multi-agent-opportunity)
- [Claude Haiku 4.5 vs Sonnet 4.5: Building Smarter AI Agents](https://atalupadhyay.wordpress.com/2025/10/20/claude-haiku-4-5-vs-sonnet-4-5-building-smarter-ai-agents/)
