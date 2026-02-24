/**
 * Scraper Tools
 * Additional AI SDK tools for scraper agents (test_strategy).
 * Created via factory so each agent run gets its own context.
 */

import { tool } from 'ai';
import { z } from 'zod';
import { runScript } from './scriptRunner.js';
import { validateOutput, getItemCount } from './outputValidator.js';
import { config } from './config.js';
import { createLogger } from './logger.js';

const log = createLogger('ScraperTools');

// Shorter timeout for test runs — leaves step budget for iteration
const TEST_TIMEOUT_MS = 60_000;

export interface ScraperToolContext {
  tenantId: string;
  sessionId: string;
  outputSchema?: Record<string, unknown> | null;
}

/**
 * Parse the last JSON line from script output.
 */
function parseLastJsonLine(output: string[]): unknown | null {
  for (let i = output.length - 1; i >= 0; i--) {
    const line = output[i].trim();
    if (!line) continue;
    try {
      return JSON.parse(line);
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Truncate a string with ellipsis.
 */
function truncate(str: string, max: number): string {
  if (str.length <= max) return str;
  return str.slice(0, max - 3) + '...';
}

/**
 * Create scraper-specific tools for the agent loop.
 */
export function createScraperTools(ctx: ScraperToolContext) {
  return {
    test_strategy: tool({
      description:
        'Test a scraper strategy by executing it in the real sandbox and validating the output. ' +
        'Returns a report with PASSED/FAILED status, error details, item count, and sample data. ' +
        'You MUST call this before calling done() to verify your strategy works.',
      inputSchema: z.object({
        strategy: z.string().describe('The strategy code to test (raw JavaScript, same format as in done())'),
        validateFn: z.string().optional().describe('Optional validate(output) function code to run against the output'),
      }),
      execute: async ({ strategy, validateFn }) => {
        const startTime = Date.now();
        log.info(`test_strategy: executing (tenant=${ctx.tenantId}, session=${ctx.sessionId})`);

        try {
          // Execute the strategy in the real sandbox
          const scriptResult = await runScript(
            strategy,
            TEST_TIMEOUT_MS,
            ctx.sessionId,
            ctx.tenantId,
            { scraper: true },
          );

          const durationMs = Date.now() - startTime;

          // Execution error
          if (scriptResult.error) {
            log.info(`test_strategy: execution error — ${scriptResult.error}`);
            return buildReport({
              passed: false,
              error: scriptResult.error,
              durationMs,
              llmCalls: scriptResult.llmCalls,
              cacheHits: scriptResult.cacheHits,
            });
          }

          // Parse the console.log JSON output
          const output = parseLastJsonLine(scriptResult.output);
          if (output == null) {
            log.info(`test_strategy: no parseable JSON output`);
            return buildReport({
              passed: false,
              error: 'Strategy produced no JSON output. Make sure the last console.log() outputs valid JSON.',
              rawOutput: scriptResult.output.slice(-3).join('\n'),
              durationMs,
              llmCalls: scriptResult.llmCalls,
              cacheHits: scriptResult.cacheHits,
            });
          }

          // Validate the output
          const validation = validateOutput({
            output,
            validateFn: validateFn || undefined,
            outputSchema: ctx.outputSchema,
          });

          const itemCount = getItemCount(output);

          if (validation.valid) {
            log.info(`test_strategy: PASSED (${itemCount ?? 0} items, ${durationMs}ms)`);
            return buildReport({
              passed: true,
              itemCount,
              durationMs,
              llmCalls: scriptResult.llmCalls,
              cacheHits: scriptResult.cacheHits,
              sampleData: formatSample(output),
            });
          } else {
            const issues = validation.issues.map(i => `- [${i.severity}] ${i.message}`).join('\n');
            log.info(`test_strategy: FAILED validation (${validation.issues.length} issues)`);
            return buildReport({
              passed: false,
              itemCount,
              validationIssues: issues,
              durationMs,
              llmCalls: scriptResult.llmCalls,
              cacheHits: scriptResult.cacheHits,
              sampleData: formatSample(output),
            });
          }
        } catch (err: any) {
          log.error(`test_strategy: unexpected error — ${err.message}`);
          return buildReport({
            passed: false,
            error: `Internal error: ${err.message}`,
            durationMs: Date.now() - startTime,
          });
        }
      },
    }),
  };
}

// ---------------------------------------------------------------------------
// Report builder
// ---------------------------------------------------------------------------

interface ReportData {
  passed: boolean;
  error?: string;
  itemCount?: number | null;
  validationIssues?: string;
  durationMs: number;
  llmCalls?: number;
  cacheHits?: number;
  rawOutput?: string;
  sampleData?: string;
}

function buildReport(data: ReportData): string {
  const lines: string[] = [];

  // Status header
  lines.push(`## ${data.passed ? 'PASSED' : 'FAILED'}`);
  lines.push('');

  // Error
  if (data.error) {
    lines.push(`**Error:** ${data.error}`);
    lines.push('');
  }

  // Metrics
  const metrics: string[] = [];
  if (data.itemCount != null) metrics.push(`Items: ${data.itemCount}`);
  metrics.push(`Duration: ${(data.durationMs / 1000).toFixed(1)}s`);
  if (data.llmCalls) metrics.push(`LLM calls: ${data.llmCalls}`);
  if (data.cacheHits) metrics.push(`Cache hits: ${data.cacheHits}`);
  lines.push(metrics.join(' | '));
  lines.push('');

  // Validation issues
  if (data.validationIssues) {
    lines.push('**Validation issues:**');
    lines.push(data.validationIssues);
    lines.push('');
  }

  // Raw output (for no-JSON-output errors)
  if (data.rawOutput) {
    lines.push('**Last output lines:**');
    lines.push('```');
    lines.push(truncate(data.rawOutput, 500));
    lines.push('```');
    lines.push('');
  }

  // Sample data
  if (data.sampleData) {
    lines.push('**Sample data (first 2 items):**');
    lines.push('```json');
    lines.push(data.sampleData);
    lines.push('```');
    lines.push('');
  }

  // Guidance
  if (data.passed) {
    lines.push('Strategy is working. Call done() with this strategy and validate function.');
  } else {
    lines.push('Fix the issues above and call test_strategy again.');
  }

  return lines.join('\n');
}

/**
 * Format a sample of the output data for the agent to inspect.
 */
function formatSample(output: unknown): string {
  try {
    // Extract the data array
    let items: unknown[] | null = null;
    if (Array.isArray(output)) {
      items = output;
    } else if (output && typeof output === 'object' && 'data' in output && Array.isArray((output as any).data)) {
      items = (output as any).data;
    }

    if (items && items.length > 0) {
      const sample = items.slice(0, 2);
      return truncate(JSON.stringify(sample, null, 2), 1500);
    }

    // Fallback: show the whole output truncated
    return truncate(JSON.stringify(output, null, 2), 1500);
  } catch {
    return '(could not serialize output)';
  }
}
