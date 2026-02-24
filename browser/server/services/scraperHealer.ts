/**
 * Scraper Healer
 * Auto-healing orchestration for broken scraper strategies.
 * Uses the agent loop to analyze page changes and generate fixed strategies.
 */

import { randomBytes } from 'crypto';
import { runAgentTask, getActiveTask } from './agentLoop.js';
import { SYSTEM_PROMPT } from './agentLoop.js';
import { saveTask } from './agentStore.js';
import { getScraper, updateScraper, saveStrategy, saveRun, getLastSuccessfulRun } from './scraperStore.js';
import { validateOutput } from './outputValidator.js';
import { runScript } from './scriptRunner.js';
import { createScraperTools } from './scraperTools.js';
import { config } from './config.js';
import { createLogger } from './logger.js';

const log = createLogger('ScraperHealer');

// ---------------------------------------------------------------------------
// Healer system prompt
// ---------------------------------------------------------------------------

const TAG_STRATEGY = '«STRATEGY»';
const TAG_STRATEGY_END = '«/STRATEGY»';
const TAG_VALIDATE = '«VALIDATE»';
const TAG_VALIDATE_END = '«/VALIDATE»';
const TAG_ANALYSIS = '«ANALYSIS»';
const TAG_ANALYSIS_END = '«/ANALYSIS»';

const HEALER_SYSTEM_PROMPT = SYSTEM_PROMPT + `

## Your Mission — Strategy Healing

A previously working scraper strategy has broken. You need to fix it.

You will receive:
- The broken strategy code
- What went wrong (validation errors, exceptions)
- The original extraction prompt

### Workflow

1. **Navigate** to the target URL, take a snapshot (accessibility tree)
2. **Analyze** what changed — compare the current page structure with what the strategy expects
3. **Decide**:
   - If selectors changed slightly → patch the strategy
   - If page structure changed significantly → rewrite the strategy
   - If site is down or radically different → report unfixable
4. **Generate** the fixed strategy and call done() with tagged sections

### Sandbox Environment

The strategy runs inside a sandboxed VM with these globals:
- **page** — a Playwright Page (already open)
- **openTab(url?)** — opens a new tab, returns a wrapped Playwright Page
- **llm.extract(content, schemaJsonString, instruction?)** — LLM extraction with caching
- **console.log()** — output collector
- **getContent({ format, scope })** — extract page content

**Use \`page.url()\` for current URL. \`window\` and \`document\` are NOT available outside of page.evaluate/$$eval/$eval.**

### When to Use llm.extract vs Selectors

- Use selectors for structured, directly-accessible data (title from h1, URL from href, date from time element)
- Use llm.extract ONLY for unstructured text that requires understanding (summarizing, classifying, extracting from prose)
- Pass markdown to llm.extract, NOT raw HTML

### How to Submit — Use done() with tagged sections

Call done() with your result using these delimiter tags. Write raw code between the tags:

${TAG_STRATEGY}
// Fixed strategy code — raw JavaScript, no escaping
${TAG_STRATEGY_END}
${TAG_VALIDATE}
function validate(output) { ... }
${TAG_VALIDATE_END}
${TAG_ANALYSIS}
pageType: listing
healAction: patched_selectors
healNotes: Updated selectors to match new page structure
${TAG_ANALYSIS_END}

IMPORTANT: Write the code DIRECTLY between the tags. Do NOT JSON-encode or escape it.
Set healAction to: patched_selectors, rewritten, or unfixable.

### MANDATORY: Test Before Submitting

You have a **test_strategy** tool. You MUST use it before calling done():

1. Write your fixed strategy code and validate function
2. Call \`test_strategy({ strategy: "...", validateFn: "..." })\`
3. If **PASSED** → call done() with the tested strategy
4. If **FAILED** → read the error report, fix the code, and test again (max 3 attempts)

**NEVER call done() without testing first.** The test runs your code in the real sandbox against the real website.`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface HealOptions {
  validationIssues?: string[];
  error?: string;
  sessionId?: string;
}

interface StrategyResult {
  strategy: string;
  validate: string;
  analysis: Record<string, unknown>;
  healAction?: string;
  healNotes?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function generateTaskId(): string {
  return 'agt_' + randomBytes(6).toString('hex');
}

function generateStrategyId(): string {
  return 'agt_' + randomBytes(6).toString('hex');
}

/**
 * Extract content between delimiter tags.
 */
function extractTag(text: string, tagOpen: string, tagClose: string): string | null {
  const startIdx = text.indexOf(tagOpen);
  if (startIdx === -1) return null;
  const contentStart = startIdx + tagOpen.length;
  const endIdx = text.indexOf(tagClose, contentStart);
  if (endIdx === -1) return null;
  return text.slice(contentStart, endIdx).trim();
}

/**
 * Parse analysis from key: value lines.
 */
function parseAnalysisText(text: string): Record<string, unknown> {
  const analysis: Record<string, unknown> = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*(\w+)\s*:\s*(.+)\s*$/);
    if (match) {
      const [, key, value] = match;
      const num = Number(value);
      if (!isNaN(num) && value.trim() === String(num)) {
        analysis[key] = num;
      } else if (value.includes(',')) {
        analysis[key] = value.split(',').map(s => s.trim());
      } else {
        analysis[key] = value.trim();
      }
    }
  }
  return analysis;
}

/**
 * Parse strategy result from agent done() output.
 * Primary: extract from «STRATEGY», «VALIDATE», «ANALYSIS» delimiter tags.
 * Fallback: try JSON parsing for backwards compatibility.
 */
function parseStrategyResult(resultText: string): StrategyResult | null {
  // Primary: delimiter tags
  const strategy = extractTag(resultText, TAG_STRATEGY, TAG_STRATEGY_END);
  if (strategy) {
    const validate = extractTag(resultText, TAG_VALIDATE, TAG_VALIDATE_END) || '';
    const analysisText = extractTag(resultText, TAG_ANALYSIS, TAG_ANALYSIS_END);
    const analysis = analysisText ? parseAnalysisText(analysisText) : {};
    const healAction = (analysis.healAction as string) || undefined;
    const healNotes = (analysis.healNotes as string) || undefined;
    // Remove heal fields from analysis object
    delete analysis.healAction;
    delete analysis.healNotes;
    log.info(`parseStrategyResult: extracted via tags (strategy=${strategy.length} chars, healAction=${healAction})`);
    return { strategy, validate, analysis, healAction, healNotes };
  }

  // Fallback: JSON parsing
  try {
    const parsed = JSON.parse(resultText);
    if (parsed && typeof parsed.strategy === 'string') {
      return parsed as StrategyResult;
    }
  } catch { /* not direct JSON */ }

  // Fallback: markdown code blocks
  const codeBlockMatch = resultText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch) {
    try {
      const parsed = JSON.parse(codeBlockMatch[1].trim());
      if (parsed && typeof parsed.strategy === 'string') {
        return parsed as StrategyResult;
      }
    } catch { /* not valid JSON in code block */ }
  }

  return null;
}

/**
 * Find the last console.log line that's valid JSON from script output.
 */
function parseScriptOutput(output: string[]): unknown | null {
  for (let i = output.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(output[i]);
    } catch { /* not JSON */ }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export async function healScraper(
  scraperId: string,
  tenantId: string,
  opts: HealOptions = {},
): Promise<{ healed: boolean; error?: string }> {
  // --- Load scraper ---
  const scraper = getScraper(scraperId);
  if (!scraper) {
    return { healed: false, error: 'Scraper not found' };
  }
  if (scraper.tenantId !== tenantId) {
    return { healed: false, error: 'Access denied' };
  }

  // --- Check healing limits ---
  if (scraper.status === 'disabled') {
    return { healed: false, error: 'Scraper is disabled' };
  }
  if (scraper.status === 'healing') {
    return { healed: false, error: 'Scraper is already being healed' };
  }
  if (scraper.healCount >= config.scraperMaxHeals) {
    updateScraper(scraperId, { status: 'broken' });
    return { healed: false, error: `Max heal attempts reached (${config.scraperMaxHeals})` };
  }
  if (scraper.lastHealAt && Date.now() - scraper.lastHealAt < config.scraperHealCooldown * 60 * 1000) {
    return { healed: false, error: 'Heal cooldown not elapsed' };
  }

  // --- Capture scraper fields before async boundary ---
  const previousStatus = scraper.status;
  const scraperUrl = scraper.url;
  const scraperPrompt = scraper.prompt;
  const scraperStrategy = scraper.strategy;
  const scraperOutputSchema = scraper.outputSchema;
  const scraperHealCount = scraper.healCount;
  const scraperConsecutiveHealFailures = scraper.consecutiveHealFailures ?? 0;

  updateScraper(scraperId, { status: 'healing' });
  log.info(`Scraper ${scraperId}: Starting heal (attempt ${scraperHealCount + 1}/${config.scraperMaxHeals})`);

  // --- Build healing instruction ---
  const instruction = `Fix this broken scraper strategy.

## Target URL
${scraperUrl}

## Original Extraction Prompt
${scraperPrompt}

## Broken Strategy
\`\`\`javascript
${scraperStrategy}
\`\`\`

## What Went Wrong
${opts.error || 'Validation failed'}
${opts.validationIssues?.join('\n') || ''}

## Output Schema
${JSON.stringify(scraperOutputSchema) || 'Not specified'}

Generate a fixed strategy that extracts the same data from the current page structure.`;

  // --- Create agent task ---
  const taskId = generateTaskId();
  const sessionId = opts.sessionId || 'default';
  const model = config.scraperModel;

  saveTask({
    taskId,
    tenantId,
    sessionId,
    instruction,
    status: 'running',
    result: null,
    error: null,
    stepCount: 0,
    model,
    createdAt: Date.now(),
    completedAt: null,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCost: 0,
  });

  // Create scraper-specific tools (test_strategy)
  const scraperTools = createScraperTools({
    tenantId,
    sessionId,
    outputSchema: scraperOutputSchema,
  });

  // Start agent loop in background (don't await directly — we listen via emitter)
  runAgentTask({
    instruction,
    tenantId,
    sessionId,
    taskId,
    maxSteps: 25,
    model,
    systemPrompt: HEALER_SYSTEM_PROMPT,
    additionalTools: scraperTools,
  }).catch(err => {
    log.error(`Scraper ${scraperId}: Heal agent task ${taskId} unhandled error: ${err.message}`);
  });

  // --- Listen for completion ---
  return new Promise<{ healed: boolean; error?: string }>((resolve) => {
    const active = getActiveTask(taskId);
    if (!active) {
      log.error(`Scraper ${scraperId}: Agent task ${taskId} not active after creation`);
      updateScraper(scraperId, { status: previousStatus });
      resolve({ healed: false, error: 'Agent task failed to start' });
      return;
    }

    const onEvent = async (event: { type: string; taskId: string; data: any }) => {
      try {
        if (event.type === 'result') {
          // Parse the done() JSON
          const resultText = event.data?.result;
          if (!resultText) {
            handleFailure('No result from agent');
            return;
          }

          const parsed = parseStrategyResult(resultText);
          if (!parsed) {
            handleFailure('Could not parse strategy result from agent output');
            return;
          }

          // Check if unfixable
          if (parsed.healAction === 'unfixable') {
            handleFailure(`Agent reported unfixable: ${parsed.healNotes || 'No details'}`);
            return;
          }

          // Test-execute the new strategy
          log.info(`Scraper ${scraperId}: Testing healed strategy...`);
          const startTime = Date.now();
          const scriptResult = await runScript(
            parsed.strategy,
            config.scraperTimeoutMs,
            sessionId,
            tenantId,
            { scraper: true },
          );

          const durationMs = Date.now() - startTime;

          if (scriptResult.error) {
            handleFailure(`Healed strategy threw: ${scriptResult.error}`, durationMs);
            return;
          }

          // Parse output from script console.log
          const output = parseScriptOutput(scriptResult.output);
          if (output == null) {
            handleFailure('Healed strategy produced no parseable output', durationMs);
            return;
          }

          // Validate output
          const lastSuccess = getLastSuccessfulRun(scraperId);
          const validation = validateOutput({
            output,
            validateFn: parsed.validate || null,
            outputSchema: scraperOutputSchema,
            lastSuccessItemCount: lastSuccess?.itemCount ?? null,
          });

          if (validation.valid) {
            // --- Success: update scraper with healed strategy ---
            const newStrategyId = generateStrategyId();

            updateScraper(scraperId, {
              strategy: parsed.strategy,
              strategyId: newStrategyId,
              validateFn: parsed.validate || undefined,
              analysis: parsed.analysis || undefined,
              status: 'active',
              healCount: scraperHealCount + 1,
              consecutiveHealFailures: 0,
              lastRunAt: Date.now(),
              lastSuccessAt: Date.now(),
            });

            saveStrategy({
              scraperId,
              strategyId: newStrategyId,
              strategy: parsed.strategy,
              validateFn: parsed.validate || undefined,
              agentTaskId: taskId,
              reason: 'healed',
            });

            saveRun({
              scraperId,
              tenantId,
              status: 'success',
              itemCount: Array.isArray(output) ? output.length : undefined,
              output,
              durationMs,
              llmCalls: scriptResult.llmCalls ?? 0,
              cacheHits: scriptResult.cacheHits ?? 0,
              healed: true,
            });

            log.info(`Scraper ${scraperId}: Healed successfully (action=${parsed.healAction}, notes=${parsed.healNotes || 'none'})`);
            cleanup();
            resolve({ healed: true });
          } else {
            // Validation failed on the healed strategy
            const issues = validation.issues.map(i => i.message);
            handleFailure('Healed strategy failed validation', durationMs, issues, output);
          }
        } else if (event.type === 'done') {
          const status = event.data?.status;
          if (status === 'failed' || status === 'aborted') {
            handleFailure(event.data?.error || `Agent ${status}`);
          }
          // If status is 'completed', the 'result' event should have already handled it.
          // If we reach here without resolving, it means no result event was emitted.
        }
      } catch (err: any) {
        log.error(`Scraper ${scraperId}: Error in heal event handler: ${err.message}`);
        handleFailure(`Internal error: ${err.message}`);
      }
    };

    function handleFailure(error: string, durationMs?: number, validationIssues?: string[], output?: unknown) {
      const newFailures = scraperConsecutiveHealFailures + 1;

      if (newFailures >= 3) {
        updateScraper(scraperId, {
          status: 'broken',
          consecutiveHealFailures: newFailures,
          healCount: scraperHealCount + 1,
        });
        log.warn(`Scraper ${scraperId}: Marked as broken after ${newFailures} consecutive heal failures`);
      } else {
        updateScraper(scraperId, {
          status: previousStatus,
          consecutiveHealFailures: newFailures,
          healCount: scraperHealCount + 1,
        });
      }

      if (durationMs != null) {
        saveRun({
          scraperId,
          tenantId,
          status: 'failed',
          output: output ?? null,
          error,
          validationIssues,
          durationMs,
          healed: true,
        });
      }

      log.warn(`Scraper ${scraperId}: Heal failed — ${error}`);
      cleanup();
      resolve({ healed: false, error });
    }

    function cleanup() {
      active!.emitter.removeListener('event', onEvent);
    }

    active.emitter.on('event', onEvent);
  });
}
