/**
 * Agent Loop
 * Core agent loop using Vercel AI SDK's generateText with stopWhen.
 * Manages active tasks, abort signals, and SSE event emission.
 */

import { generateText, stepCountIs, hasToolCall } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { EventEmitter } from 'events';
import { createAgentTools } from './agentTools.js';
import { getPage } from './sessionManager.js';
import { saveTask, completeTask, saveStep } from './agentStore.js';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { AgentTask } from './types.js';

const log = createLogger('AgentLoop');

// --- Pricing (per million tokens) ---

const MODEL_PRICING: Record<string, { input: number; cachedInput: number; output: number }> = {
  'gpt-5.2':                    { input: 1.75,  cachedInput: 0.175, output: 14.00 },
  'gpt-5':                      { input: 1.25,  cachedInput: 0.125, output: 10.00 },
  'gpt-5-nano':                 { input: 0.05,  cachedInput: 0.005, output: 0.40 },
  'gpt-4o':                     { input: 2.50,  cachedInput: 1.25,  output: 10.00 },
  'gpt-4o-mini':                { input: 0.15,  cachedInput: 0.075, output: 0.60 },
  'o4-mini':                    { input: 1.10,  cachedInput: 0.275, output: 4.40 },
  'claude-sonnet-4-20250514':   { input: 3.00,  cachedInput: 0.30,  output: 15.00 },
  'claude-haiku-4-5-20251001':  { input: 1.00,  cachedInput: 0.10,  output: 5.00 },
};
const DEFAULT_PRICING = { input: 5.00, cachedInput: 0.50, output: 15.00 };

function calcCost(inputTokens: number, outputTokens: number, model: string, cacheReadTokens = 0): number {
  const p = MODEL_PRICING[model] || DEFAULT_PRICING;
  const regularInput = Math.max(0, inputTokens - cacheReadTokens);
  return (regularInput * p.input + cacheReadTokens * p.cachedInput + outputTokens * p.output) / 1_000_000;
}

// --- Active task tracking ---

interface ActiveTask {
  emitter: EventEmitter;
  abortController: AbortController;
  tenantId: string;
}

const activeTasks = new Map<string, ActiveTask>();

export function getActiveTask(taskId: string): ActiveTask | undefined {
  return activeTasks.get(taskId);
}

export function abortTask(taskId: string): boolean {
  const task = activeTasks.get(taskId);
  if (!task) return false;
  task.abortController.abort();
  return true;
}

// --- Model resolution ---

function resolveModel(modelId: string) {
  if (modelId.startsWith('claude')) {
    return anthropic(modelId);
  }
  return openai(modelId);
}

// --- System prompt ---

export const SYSTEM_PROMPT = `You are an autonomous browser agent. You control a real browser and can see pages through their accessibility tree — a structured text representation showing interactive elements with reference IDs like [e1], [e2].

## How You See Pages

After each action, you receive an accessibility tree snapshot showing the current page state:

\`\`\`
- navigation "Main Menu":
  - link "Home" [e1] → /
  - link "Products" [e2] → /products
- main:
  - heading "Welcome" [level=1]
  - searchbox "Search" [e3] placeholder="Type to search..."
  - button "Go" [e4]
\`\`\`

Elements with [eN] refs are interactive — you can click, type into, or select them.

## Your Tools

- **think(message, emotion)** — Express your reasoning or reaction. Emotions: curious,
  confident, focused, confused, hopeful, satisfied, concerned, determined, surprised.
- **snapshot()** — See the current page (accessibility tree). Always call this when unsure about page state.
- **navigate(url)** — Go to a URL. Returns a snapshot.
- **click(ref)** — Click an element by its ref ID. Returns a snapshot.
- **type(ref, text)** — Type text into an input. Set clear=true (default) to replace existing text, submit=true to press Enter.
- **select_option(ref, value)** — Select a dropdown option.
- **press_key(key)** — Press a key (Enter, Tab, Escape, ArrowDown, Control+a, etc.).
- **scroll(direction)** — Scroll the page up or down.
- **wait(ms)** — Wait for dynamic content to load (max 10s).
- **go_back()** — Browser history back.
- **extract_content(format)** — Extract page content as markdown, html, json, or links.
- **done(result)** — Signal task completion with your FULL answer.

## Rules

1. **Use think() to reason.** Before complex decisions, multi-step plans, or when you notice
   something unexpected, call think() with your reasoning and emotion. Don't think() before
   every action — only when genuine reasoning is needed.
2. **Observe first.** If you're not sure what's on the page, call snapshot() before acting.
3. **Use refs from the LATEST snapshot.** If the page changed, take a new snapshot — old refs may be stale.
4. **Be efficient.** Don't take unnecessary snapshots. After click/type/navigate, you already get a fresh snapshot in the result.
5. **Handle errors gracefully.** If a ref is not found, take a new snapshot and try again. If an approach fails 2-3 times, try a different strategy.
6. **Don't loop.** If you try the same action 3 times without progress, explain what's blocking you and call done() with what you have.
7. **Call done() with your FULL answer.** Include ALL requested content — every piece of data,
   every finding, every item the user asked for. Do NOT summarize. The done() result is shown
   directly to the user.
8. **Scroll hints matter.** The snapshot shows "--- scrollable: Npx below ---" when there's more content. Scroll down to see it.
9. **For data extraction**, prefer extract_content(format="markdown") over reading the full a11y tree — it's cleaner for reading content.
10. **For interaction**, always use snapshot() to find refs, then click/type/select by ref.`;

// --- Summarize helper ---

function summarize(result: any, maxLen: number): string {
  const str = typeof result === 'string' ? result : JSON.stringify(result);
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

// --- Main loop ---

export interface RunAgentOptions {
  instruction: string;
  tenantId: string;
  sessionId: string;
  taskId: string;
  maxSteps: number;
  model: string;
  vpn?: string;
  systemPrompt?: string;
  additionalTools?: Record<string, any>;
}

export async function runAgentTask(options: RunAgentOptions): Promise<void> {
  const { instruction, tenantId, sessionId, taskId, maxSteps, model, vpn } = options;

  const emitter = new EventEmitter();
  const abortController = new AbortController();

  // Register active task
  activeTasks.set(taskId, { emitter, abortController, tenantId });

  // Timeout
  const timeout = setTimeout(() => {
    abortController.abort();
  }, config.agentTimeoutMs);

  let stepNumber = 0;
  let emitIndex = 0;
  let totalInputTokens = 0, totalOutputTokens = 0, totalCost = 0;
  let finalResult: string | null = null;
  let finalError: string | null = null;

  try {
    // Get page
    const page = await getPage(tenantId, sessionId, { vpn });

    // Create tools
    const baseTools = createAgentTools({ page, tenantId, sessionId });
    const tools = options.additionalTools
      ? { ...baseTools, ...options.additionalTools }
      : baseTools;

    // Resolve model
    const llmModel = resolveModel(model);

    // Add headroom for think-only steps
    const effectiveMaxSteps = maxSteps + Math.ceil(maxSteps * 0.4);

    log.info(`Task ${taskId}: Starting (model=${model}, maxSteps=${maxSteps}, effective=${effectiveMaxSteps}, session=${sessionId})`);
    emitter.emit('event', { type: 'started', taskId, data: { instruction, sessionId } });

    // Run agent loop
    const result = await generateText({
      model: llmModel,
      system: options.systemPrompt || SYSTEM_PROMPT,
      prompt: instruction,
      tools,
      stopWhen: [stepCountIs(effectiveMaxSteps), hasToolCall('done')],
      abortSignal: abortController.signal,
      onStepFinish: (step) => {
        // Detect think-only steps (don't count towards step number)
        const isThinkOnly = step.toolCalls?.length === 1 && (step.toolCalls[0] as any).toolName === 'think';
        if (!isThinkOnly) stepNumber++;

        // Accumulate token usage (including cache details from AI SDK v6)
        const usage = (step as any).usage;
        const stepInput = usage?.inputTokens || 0;
        const stepOutput = usage?.outputTokens || 0;
        const stepCacheRead = usage?.inputTokenDetails?.cacheReadTokens || 0;
        totalInputTokens += stepInput;
        totalOutputTokens += stepOutput;
        const stepCost = calcCost(stepInput, stepOutput, model, stepCacheRead);
        totalCost += stepCost;

        // Emit action event
        if (step.toolCalls && step.toolCalls.length > 0) {
          const stepData = {
            stepNumber: isThinkOnly ? stepNumber + 1 : stepNumber,
            isThought: isThinkOnly,
            thinking: step.text || null,
            tools: step.toolCalls.map((tc: any) => ({
              name: tc.toolName,
              args: tc.input || tc.args,
            })),
            results: (step.toolResults || []).map((tr: any) => ({
              name: tr.toolName,
              success: !String(tr.output || tr.result || '').startsWith('Error') && !String(tr.output || tr.result || '').startsWith('Failed'),
              summary: summarize(tr.output || tr.result, 200),
            })),
            usage: { inputTokens: stepInput, outputTokens: stepOutput, cacheReadTokens: stepCacheRead, cost: stepCost, totalCost },
          };

          emitter.emit('event', { type: 'action', taskId, data: stepData });

          try { saveStep(taskId, emitIndex++, stepData); } catch (e: any) {
            log.error(`Task ${taskId}: Failed to persist step — ${e.message}`);
          }
        }

        log.info(`Task ${taskId}: ${isThinkOnly ? 'Think' : 'Step ' + stepNumber} (${step.toolCalls?.map((tc: any) => tc.toolName).join(', ') || 'text'}) in=${stepInput}${stepCacheRead ? ' cached=' + stepCacheRead : ''} out=${stepOutput} cost=$${stepCost.toFixed(4)} total=$${totalCost.toFixed(4)}`);
      },
    });

    // Check if the agent called done() — extract result from last tool call
    const lastStep = result.steps?.[result.steps.length - 1];
    const doneCall = lastStep?.toolCalls?.find((tc: any) => tc.toolName === 'done');

    if (doneCall) {
      finalResult = (doneCall as any).input?.result || (doneCall as any).args?.result || result.text || null;
    } else {
      finalResult = result.text || null;
    }

    log.info(`Task ${taskId}: Completed in ${stepNumber} steps`);

    // Emit result
    if (finalResult) {
      emitter.emit('event', { type: 'result', taskId, data: { result: finalResult } });
    }

    // Mark completed
    completeTask(taskId, 'completed', finalResult, null, stepNumber, totalInputTokens, totalOutputTokens, totalCost);
    emitter.emit('event', {
      type: 'done', taskId,
      data: { status: 'completed', steps: stepNumber, model, totalInputTokens, totalOutputTokens, totalCost },
    });

  } catch (err: any) {
    if (err.name === 'AbortError' || abortController.signal.aborted) {
      finalError = 'Task aborted';
      completeTask(taskId, 'aborted', null, finalError, stepNumber, totalInputTokens, totalOutputTokens, totalCost);
      emitter.emit('event', {
        type: 'done', taskId,
        data: { status: 'aborted', steps: stepNumber, model, totalInputTokens, totalOutputTokens, totalCost },
      });
      log.info(`Task ${taskId}: Aborted at step ${stepNumber}`);
    } else {
      finalError = err.message || 'Unknown error';
      log.error(`Task ${taskId}: Failed — ${finalError}`);
      emitter.emit('event', { type: 'error', taskId, data: { message: finalError } });
      completeTask(taskId, 'failed', null, finalError, stepNumber, totalInputTokens, totalOutputTokens, totalCost);
      emitter.emit('event', {
        type: 'done', taskId,
        data: { status: 'failed', steps: stepNumber, model, error: finalError, totalInputTokens, totalOutputTokens, totalCost },
      });
    }
  } finally {
    clearTimeout(timeout);
    activeTasks.delete(taskId);
  }
}
