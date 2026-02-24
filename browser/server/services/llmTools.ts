/**
 * LLM Tools
 * Provides llm.extract() for scraper strategy execution.
 * SHA-256 content caching to minimize LLM costs on repeat runs.
 */

import { createHash } from 'crypto';
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { config } from './config.js';
import { createLogger } from './logger.js';
import { getCachedResponse, setCachedResponse } from './scraperStore.js';

const log = createLogger('LLMTools');

// --- Model resolution (same pattern as agentLoop) ---

function resolveModel(modelId: string) {
  if (modelId.startsWith('claude')) {
    return anthropic(modelId);
  }
  return openai(modelId);
}

function computeCacheKey(content: string, schema: string, instruction?: string): string {
  const hash = createHash('sha256');
  hash.update(content);
  hash.update(schema);
  if (instruction) hash.update(instruction);
  return hash.digest('hex');
}

// --- JSON parsing with fallback ---

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Try extracting JSON from markdown code blocks
    const match = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (match) {
      try {
        return JSON.parse(match[1].trim());
      } catch { /* fall through */ }
    }
    // Try finding first { or [ to last } or ]
    const start = text.search(/[{[]/);
    const lastBrace = text.lastIndexOf('}');
    const lastBracket = text.lastIndexOf(']');
    const end = Math.max(lastBrace, lastBracket);
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch { /* fall through */ }
    }
    throw new Error('Failed to parse LLM output as JSON');
  }
}

// --- Tracker ---

export interface LLMTracker {
  calls: number;
  cacheHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

// --- Extract result ---

export type ExtractResult =
  | { status: 'success'; data: unknown }
  | { status: 'error'; message: string };

// --- Factory ---

export interface LLMTools {
  tools: {
    extract: (content: string, schema: string, instruction?: string) => Promise<ExtractResult>;
  };
  tracker: LLMTracker;
}

export function createLLMTools(tenantId: string): LLMTools {
  const tracker: LLMTracker = {
    calls: 0,
    cacheHits: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
  };

  const model = config.scraperExtractModel;

  async function extract(content: string, schema: string, instruction?: string): Promise<ExtractResult> {
    tracker.calls++;

    // Check cache (SQLite-backed)
    const key = computeCacheKey(content, schema, instruction);
    const cached = getCachedResponse(key);
    if (cached !== null) {
      tracker.cacheHits++;
      log.debug(`Tenant ${tenantId}: extract cache hit`);
      return cached as ExtractResult;
    }

    try {
      const prompt = [
        'Extract structured data from the content below.',
        instruction ? `Instructions: ${instruction}` : '',
        `Output JSON schema: ${schema}`,
        '',
        'Respond with ONLY valid JSON matching the schema. No explanation.',
        '',
        '---',
        content,
      ].filter(Boolean).join('\n');

      const result = await generateText({
        model: resolveModel(model),
        prompt,
      });

      // Track tokens
      const usage = (result as any).usage;
      const inputTokens = usage?.inputTokens || 0;
      const outputTokens = usage?.outputTokens || 0;
      tracker.totalInputTokens += inputTokens;
      tracker.totalOutputTokens += outputTokens;

      const data = parseJSON(result.text);
      const response: ExtractResult = { status: 'success', data };

      // Cache result (SQLite-backed)
      setCachedResponse(key, response, {
        contentPreview: content.slice(0, 200),
        schemaPreview: schema.slice(0, 200),
        model,
        inputTokens,
        outputTokens,
      });

      log.debug(`Tenant ${tenantId}: extract success (model=${model}, in=${inputTokens}, out=${outputTokens})`);
      return response;
    } catch (err: any) {
      log.error(`Tenant ${tenantId}: extract failed — ${err.message}`);
      return { status: 'error', message: err.message };
    }
  }

  return { tools: { extract }, tracker };
}
