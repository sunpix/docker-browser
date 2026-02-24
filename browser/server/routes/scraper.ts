/**
 * Scraper Route Handlers
 * /scraper, /scraper/:id, /scraper/:id/run, /scraper/:id/heal,
 * /scraper/:id/strategy, /scraper/:id/strategy/history,
 * /scraper/:id/runs, /admin/scraper/cache
 */

import { randomBytes, createHash } from 'crypto';
import { runAgentTask, getActiveTask } from '../services/agentLoop.js';
import { SYSTEM_PROMPT } from '../services/agentLoop.js';
import { saveTask } from '../services/agentStore.js';
import { runScript } from '../services/scriptRunner.js';
import { createScraperTools } from '../services/scraperTools.js';
import { config } from '../services/config.js';
import { createLogger } from '../services/logger.js';
import { readBody, getSessionId, getVpnConfig } from './helpers.js';
import {
  createScraper, getScraper, getScraperByHash, listScrapers, updateScraper,
  deleteScraperCascade, saveStrategy, listStrategies, saveRun, listRuns,
  getLastSuccessfulRun, getCacheStats, clearCache,
} from '../services/scraperStore.js';
import { validateOutput } from '../services/outputValidator.js';
import { healScraper } from '../services/scraperHealer.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext } from '../services/types.js';

const log = createLogger('ScraperRoute');

// ---------------------------------------------------------------------------
// System Prompt
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Delimiter tags for strategy extraction (avoids JSON escaping issues)
// ---------------------------------------------------------------------------

const TAG_STRATEGY = '«STRATEGY»';
const TAG_STRATEGY_END = '«/STRATEGY»';
const TAG_VALIDATE = '«VALIDATE»';
const TAG_VALIDATE_END = '«/VALIDATE»';
const TAG_ANALYSIS = '«ANALYSIS»';
const TAG_ANALYSIS_END = '«/ANALYSIS»';

export const SCRAPER_SYSTEM_PROMPT = SYSTEM_PROMPT + `

## Your Mission — Strategy Generation

Generate a short, clean Playwright script that extracts data from a website.

### Exploration (use your browser tools)

1. **Navigate** to the target URL, take a snapshot (a11y tree)
2. **Find the URL pattern**: look at links in the a11y tree, find the repeated pattern (e.g. links to \`/article/123\`, \`/job/456\`). That's your link selector.
3. **Visit one detail page**: click a detail link, take a snapshot. Note what the page looks like.
4. **Generate** the strategy and call done()

### The Two-Container Rule

Your strategy finds only **2 things**:
1. **Link selector** — collects detail URLs from the listing (e.g. \`a[href^="/article/"]\`)
2. **Content** — on each detail page, extract markdown via \`tab.getContent({ format: 'markdown', scope: 'article' })\`

Then pass the markdown to \`llm.extract()\` to pull out the requested fields. That's it. No complex DOM traversal, no clone-and-strip tricks, no custom date parsers.

### When to use llm.extract

- If a field is **trivially in the DOM** (title from \`h1\`, URL from \`href\`), grab it with a one-line selector
- For **everything else** (summary, content body, category, dates, tags), pass the page markdown to \`llm.extract()\` in **one call** and let the LLM figure it out
- Combine ALL LLM fields in ONE call per page — never call llm.extract multiple times per page
- If ALL fields are trivially in the DOM, skip llm.extract entirely

### Sandbox

Available globals (already set up, do NOT import anything):
- \`page\` — Playwright Page, already open
- \`openTab(url?)\` — open a new tab, returns a Playwright Page. Close with \`await tab.close()\`
- \`llm.extract(markdownContent, jsonSchemaString, instruction?)\` — returns \`{ status: 'success', data }\` or \`{ status: 'error', message }\`
- \`console.log()\`, \`getContent({ format, scope })\`
- Standard JS: URL, JSON, Math, Date, RegExp, Promise, setTimeout, etc.

**Forbidden**: import, require, process, global, globalThis.
**Not available outside page.evaluate**: window, document, location. Use \`page.url()\` for the current URL.
**Do NOT** wrap code in \`(async () => { ... })()\` — it's already wrapped for you.

### Keep It Short

The ideal strategy is **30–60 lines**. Follow this pattern exactly:

\`\`\`javascript
const startUrl = 'https://example.com/articles';
const errors = [];

// 1. Go to listing, collect URLs
await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
const urls = await page.$$eval('a[href^="/article/"]', as => [...new Set(as.map(a => a.href))]);

// 2. Visit detail pages in parallel batches
const data = [];
for (let i = 0; i < urls.length; i += 5) {
  const batch = urls.slice(i, i + 5);
  const results = await Promise.all(batch.map(async (url) => {
    const tab = await openTab(url);
    try {
      // One-liner selectors for trivial fields
      const title = await tab.$eval('h1', el => el.textContent.trim()).catch(() => null);

      // Markdown + llm.extract for everything else
      const md = await tab.getContent({ format: 'markdown', scope: 'article' });
      const schema = JSON.stringify({
        type: 'object',
        properties: {
          summary: { type: 'string', description: '1-2 sentence summary' },
          content: { type: 'string', description: 'Full article text, plain text with paragraphs' },
          category: { type: ['string', 'null'] },
          published_time: { type: ['string', 'null'], description: 'ISO 8601 if possible' },
        },
        required: ['summary', 'content'],
      });
      const llmResult = await llm.extract(md, schema, 'Extract article fields. Ignore nav/footer/related links.');
      if (llmResult.status !== 'success') throw new Error(llmResult.message);

      return { title, url, ...llmResult.data };
    } catch (e) {
      errors.push({ url, message: String(e) });
      return null;
    } finally {
      await tab.close().catch(() => {});
    }
  }));
  for (const r of results) if (r) data.push(r);
}

// 3. Output
console.log(JSON.stringify({ data, errors, metadata: { startUrl, countCollected: data.length } }));
\`\`\`

**DO NOT** add: custom date parsers, DOM cloning, complex evaluate blocks, or helper functions longer than 3 lines.
If the listing page itself has all the data (no detail pages needed), just extract directly and skip step 2.

### MANDATORY: Test Before Submitting

You have a **test_strategy** tool. You MUST use it before calling done():

1. Write your strategy code and validate function
2. Call \`test_strategy({ strategy: "...", validateFn: "..." })\`
3. If **PASSED** → call done() with the tested strategy
4. If **FAILED** → read the error report, fix the code, and test again (max 3 attempts)

**NEVER call done() without testing first.** The test runs your code in the real sandbox against the real website.

### How to Submit

After test_strategy returns PASSED, call done() with delimiter tags. Write raw code — no JSON encoding:

${TAG_STRATEGY}
// strategy code here (30-60 lines)
${TAG_STRATEGY_END}
${TAG_VALIDATE}
function validate(output) {
  if (!output || !Array.isArray(output.data)) return { valid: false, issues: [{ type: 'no_data', message: 'Missing data array' }] };
  if (output.data.length === 0) return { valid: false, issues: [{ type: 'empty', message: 'No items' }] };
  return { valid: true, issues: [] };
}
${TAG_VALIDATE_END}
${TAG_ANALYSIS}
pageType: listing
linkSelector: a[href^="/article/"]
estimatedItems: 20
fieldsFromSelectors: title, url
fieldsFromLLM: summary, content, category
${TAG_ANALYSIS_END}

Write code DIRECTLY between tags. Do NOT JSON-encode or escape.`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function generateScraperId(): string {
  return 'scr_' + randomBytes(6).toString('hex');
}

function generateStrategyId(): string {
  return 'str_' + randomBytes(6).toString('hex');
}

function generateTaskId(): string {
  return 'agt_' + randomBytes(6).toString('hex');
}

function computeSchemaHash(url: string, prompt: string, schema?: object): string {
  return createHash('sha256')
    .update(url + prompt + (schema ? JSON.stringify(schema) : ''))
    .digest('hex');
}

/**
 * Parse the last JSON line from script output.
 * Strategies output via console.log(JSON.stringify({...})), so we look for
 * the LAST line in the output array that parses as valid JSON.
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
 * Extract content between delimiter tags.
 * Tags use « » guillemets to avoid collision with code content.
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
 * Parse analysis from key: value lines (no JSON needed).
 */
function parseAnalysisText(text: string): Record<string, unknown> {
  const analysis: Record<string, unknown> = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*(\w+)\s*:\s*(.+)\s*$/);
    if (match) {
      const [, key, value] = match;
      // Auto-convert numbers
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
function parseStrategyFromResult(result: unknown): {
  strategy: string;
  validate: string;
  analysis: Record<string, unknown>;
} | null {
  if (typeof result !== 'string' && typeof result !== 'object') {
    log.error(`parseStrategy: unexpected type (${typeof result})`);
    return null;
  }

  const text = typeof result === 'string' ? result : JSON.stringify(result);

  // Primary: delimiter tags
  const strategy = extractTag(text, TAG_STRATEGY, TAG_STRATEGY_END);
  if (strategy) {
    const validate = extractTag(text, TAG_VALIDATE, TAG_VALIDATE_END) || '';
    const analysisText = extractTag(text, TAG_ANALYSIS, TAG_ANALYSIS_END);
    const analysis = analysisText ? parseAnalysisText(analysisText) : {};
    log.info(`parseStrategy: extracted via tags (strategy=${strategy.length} chars, validate=${validate.length} chars)`);
    return { strategy, validate, analysis };
  }

  // Fallback: JSON parsing (for submit_strategy tool or legacy done())
  if (typeof result === 'object' && result && (result as any).strategy) {
    return { strategy: (result as any).strategy, validate: (result as any).validate || '', analysis: (result as any).analysis || {} };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed?.strategy) {
      return { strategy: parsed.strategy, validate: parsed.validate || '', analysis: parsed.analysis || {} };
    }
  } catch { /* not JSON */ }

  log.error(`parseStrategy: no tags or JSON found (len=${text.length}, first 200: ${text.slice(0, 200)})`);
  return null;
}

// ---------------------------------------------------------------------------
// POST /scraper — Create scraper & start strategy generation
// ---------------------------------------------------------------------------

export async function handleScraperCreate(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext,
): Promise<void> {
  try {
    if (!config.scraperEnabled) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper system is disabled' }));
      return;
    }

    const body = await readBody(req);
    const { url, prompt, name, schema, config: scraperConfig } = body;

    if (!url || typeof url !== 'string' || !url.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing or empty "url" field' }));
      return;
    }

    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing or empty "prompt" field' }));
      return;
    }

    // Dedup check via schema hash
    const schemaHash = computeSchemaHash(url.trim(), prompt.trim(), schema);
    const existing = getScraperByHash(ctx.tenantId, schemaHash);
    if (existing) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: 'A scraper with the same URL, prompt, and schema already exists',
        scraperId: existing.id,
        status: existing.status,
      }));
      return;
    }

    const scraperId = generateScraperId();
    const taskId = generateTaskId();
    const sessionId = getSessionId(ctx.url, body);
    const vpnConfig = getVpnConfig(ctx.url, body);
    const model = body.model || config.scraperModel;

    // Create scraper record (status: 'generating')
    createScraper({
      id: scraperId,
      tenantId: ctx.tenantId,
      name: name || `Scraper for ${new URL(url.trim()).hostname}`,
      url: url.trim(),
      prompt: prompt.trim(),
      schemaHash,
      outputSchema: schema,
      config: scraperConfig,
      agentTaskId: taskId,
    });

    // Build instruction for the agent
    let instruction = `Generate a scraper strategy for ${url.trim()}. Extract: ${prompt.trim()}.`;
    if (schema) {
      instruction += `\n\nOutput schema:\n${JSON.stringify(schema, null, 2)}`;
    }

    // Persist initial task state to agent store
    saveTask({
      taskId,
      tenantId: ctx.tenantId,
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
      tenantId: ctx.tenantId,
      sessionId,
      outputSchema: schema,
    });

    // Start agent task in background with scraper system prompt
    runAgentTask({
      instruction,
      tenantId: ctx.tenantId,
      sessionId,
      taskId,
      maxSteps: Math.min(body.maxSteps || config.agentMaxSteps, 70),
      model,
      vpn: vpnConfig || undefined,
      systemPrompt: SCRAPER_SYSTEM_PROMPT,
      additionalTools: scraperTools,
    }).catch(err => {
      log.error(`Scraper ${scraperId} agent task ${taskId} unhandled error: ${err.message}`);
    });

    // Set up completion listener to process the agent result
    const active = getActiveTask(taskId);
    if (active) {
      let capturedResult: string | null = null;

      const onEvent = async (event: any) => {
        try {
          // Capture result from the 'result' event (fires before 'done')
          if (event.type === 'result') {
            capturedResult = event.data?.result ?? null;
            log.info(`Scraper ${scraperId}: captured result from 'result' event (type=${typeof capturedResult}, len=${capturedResult?.length ?? 0})`);
          }

          if (event.type === 'done') {
            active.emitter.removeListener('event', onEvent);

            const doneStatus = event.data?.status;
            if (doneStatus !== 'completed') {
              updateScraper(scraperId, {
                status: 'broken',
                agentTaskId: taskId,
              });
              log.error(`Scraper ${scraperId}: agent task ${taskId} ended with status=${doneStatus}`);
              return;
            }

            // Use captured result first, then fall back to loading from DB
            let rawResult = capturedResult;
            if (!rawResult) {
              const { loadTask } = await import('../services/agentStore.js');
              const completedTask = loadTask(taskId);
              rawResult = completedTask?.result ?? null;
              log.info(`Scraper ${scraperId}: loaded result from DB (type=${typeof rawResult}, len=${rawResult?.length ?? 0})`);
            }

            if (!rawResult) {
              updateScraper(scraperId, { status: 'broken' });
              log.error(`Scraper ${scraperId}: agent produced no result`);
              return;
            }

            log.info(`Scraper ${scraperId}: processing result (first 200 chars): ${rawResult.slice(0, 200)}`);
            await processStrategyResult(scraperId, taskId, rawResult, ctx.tenantId, sessionId);
          }
        } catch (err: any) {
          log.error(`Scraper ${scraperId}: event handler error: ${err.message}`);
          updateScraper(scraperId, { status: 'broken' });
        }
      };

      active.emitter.on('event', onEvent);
    }

    log.info(`Scraper ${scraperId} created, agent task ${taskId} started (tenant=${ctx.tenantId})`);

    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      scraperId,
      taskId,
      status: 'generating',
      streamUrl: `/agent/stream/${taskId}`,
    }));
  } catch (err: any) {
    const status = err.message === 'Request body too large' ? 413
      : err.message === 'Invalid JSON' ? 400 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

/**
 * Process the raw strategy result from the agent.
 * The agent has already tested its strategy via test_strategy tool, so this is
 * a single verification pass: parse → test-execute → validate → activate or broken.
 */
async function processStrategyResult(
  scraperId: string,
  taskId: string,
  rawResult: unknown,
  tenantId: string,
  sessionId: string,
): Promise<void> {
  // Parse the done() result
  const parsed = parseStrategyFromResult(rawResult);
  if (!parsed) {
    log.error(`Scraper ${scraperId}: could not parse agent result as strategy JSON`);
    updateScraper(scraperId, { status: 'broken' });
    return;
  }

  const { strategy, validate, analysis } = parsed;
  const strategyId = generateStrategyId();

  log.info(`Scraper ${scraperId}: verifying strategy ${strategyId}`);

  try {
    // Verification run — the agent already tested, this confirms in a clean context
    const scriptResult = await runScript(
      strategy,
      config.scraperTimeoutMs,
      sessionId,
      tenantId,
      { scraper: true },
    );

    if (scriptResult.error) {
      log.warn(`Scraper ${scraperId}: strategy verification error: ${scriptResult.error}`);
      updateScraper(scraperId, {
        strategyId,
        strategy,
        validateFn: validate || undefined,
        analysis: analysis as any,
        status: 'broken',
        agentTaskId: taskId,
      });
      saveStrategy({
        scraperId, strategyId, strategy,
        validateFn: validate || undefined,
        agentTaskId: taskId,
        reason: 'initial_generation_failed_execution',
      });
      saveRun({
        scraperId, tenantId,
        status: 'failed',
        error: scriptResult.error,
        durationMs: scriptResult.duration,
        llmCalls: scriptResult.llmCalls,
        cacheHits: scriptResult.cacheHits,
      });
      return;
    }

    // Parse the strategy output (last JSON line from console.log)
    const output = parseLastJsonLine(scriptResult.output);

    // Validate the output
    const scraper = getScraper(scraperId);
    const lastSuccess = getLastSuccessfulRun(scraperId);
    const validation = validateOutput({
      output,
      validateFn: validate || undefined,
      outputSchema: scraper?.outputSchema,
      lastSuccessItemCount: lastSuccess?.itemCount,
    });

    const { getItemCount } = await import('../services/outputValidator.js');
    const itemCount = getItemCount(output);

    if (validation.valid) {
      // Strategy works — activate the scraper
      updateScraper(scraperId, {
        strategyId,
        strategy,
        validateFn: validate || undefined,
        analysis: analysis as any,
        status: 'active',
        agentTaskId: taskId,
      });

      saveStrategy({
        scraperId, strategyId, strategy,
        validateFn: validate || undefined,
        agentTaskId: taskId,
        reason: 'initial_generation',
      });

      saveRun({
        scraperId, tenantId,
        status: 'success',
        itemCount: itemCount ?? undefined,
        output,
        durationMs: scriptResult.duration,
        llmCalls: scriptResult.llmCalls,
        cacheHits: scriptResult.cacheHits,
      });

      log.info(`Scraper ${scraperId}: strategy verified and activated (${itemCount ?? 0} items)`);
    } else {
      // Verification failed — mark broken (agent already had its chance to iterate)
      updateScraper(scraperId, {
        strategyId,
        strategy,
        validateFn: validate || undefined,
        analysis: analysis as any,
        status: 'broken',
        agentTaskId: taskId,
      });

      saveStrategy({
        scraperId, strategyId, strategy,
        validateFn: validate || undefined,
        agentTaskId: taskId,
        reason: 'initial_generation_failed_validation',
      });

      saveRun({
        scraperId, tenantId,
        status: 'validation_failed',
        output,
        error: validation.issues.map(i => i.message).join('; '),
        validationIssues: validation.issues.map(i => i.message),
        durationMs: scriptResult.duration,
        llmCalls: scriptResult.llmCalls,
        cacheHits: scriptResult.cacheHits,
      });

      log.warn(`Scraper ${scraperId}: verification failed — marked broken`);
    }
  } catch (err: any) {
    log.error(`Scraper ${scraperId}: strategy verification error: ${err.message}`);
    updateScraper(scraperId, { status: 'broken' });
  }
}

// ---------------------------------------------------------------------------
// GET /scraper — List scrapers for tenant
// ---------------------------------------------------------------------------

export async function handleScraperList(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext,
): Promise<void> {
  try {
    const scrapers = listScrapers(ctx.tenantId);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      scrapers: scrapers.map(s => ({
        id: s.id,
        name: s.name,
        url: s.url,
        prompt: s.prompt,
        status: s.status,
        healCount: s.healCount,
        lastRunAt: s.lastRunAt,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
    }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// GET /scraper/:id — Get scraper details
// ---------------------------------------------------------------------------

export async function handleScraperGet(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    const recentRuns = listRuns(id, 5);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ...scraper,
      recentRunCount: recentRuns.length,
      recentRuns: recentRuns.map(r => ({
        id: r.id,
        status: r.status,
        itemCount: r.itemCount,
        durationMs: r.durationMs,
        createdAt: r.createdAt,
      })),
    }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// DELETE /scraper/:id — Delete scraper (cascade)
// ---------------------------------------------------------------------------

export async function handleScraperDelete(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    deleteScraperCascade(id);
    log.info(`Scraper ${id} deleted by tenant ${ctx.tenantId}`);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ deleted: true, scraperId: id }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// POST /scraper/:id/run — Execute scraper strategy
// ---------------------------------------------------------------------------

export async function handleScraperRun(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    if (scraper.status !== 'active' && scraper.status !== 'broken') {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: `Scraper is in "${scraper.status}" state, cannot run`,
        status: scraper.status,
      }));
      return;
    }

    if (!scraper.strategy) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper has no strategy' }));
      return;
    }

    const body = req.method === 'POST' ? await readBody(req).catch(() => ({})) : {};
    const sessionId = getSessionId(ctx.url, body);
    const timeout = Math.min(body.timeout || config.scraperTimeoutMs, config.scraperTimeoutMs);

    // Execute the strategy
    const scriptResult = await runScript(
      scraper.strategy,
      timeout,
      sessionId,
      ctx.tenantId,
      { scraper: true },
    );

    // Parse the console.log JSON output
    const output = parseLastJsonLine(scriptResult.output);

    // Run validation
    const lastSuccess = getLastSuccessfulRun(id);
    const validation = validateOutput({
      output,
      validateFn: scraper.validateFn,
      outputSchema: scraper.outputSchema,
      lastSuccessItemCount: lastSuccess?.itemCount,
    });

    // Determine run status
    let runStatus: string;
    if (scriptResult.error) {
      runStatus = scriptResult.error.includes('timed out') ? 'timeout' : 'failed';
    } else if (!validation.valid) {
      runStatus = 'validation_failed';
    } else {
      runStatus = 'success';
    }

    // Count items
    const { getItemCount } = await import('../services/outputValidator.js');
    const itemCount = getItemCount(output);

    // Save run record
    const runId = saveRun({
      scraperId: id,
      tenantId: ctx.tenantId,
      status: runStatus,
      itemCount: itemCount ?? undefined,
      output,
      error: scriptResult.error || undefined,
      validationIssues: validation.issues.length > 0
        ? validation.issues.map(i => i.message)
        : undefined,
      durationMs: scriptResult.duration,
      llmCalls: scriptResult.llmCalls,
      cacheHits: scriptResult.cacheHits,
    });

    // Update scraper lastRunAt
    const scraperUpdates: Record<string, unknown> = { lastRunAt: Date.now() };
    if (runStatus === 'success') {
      scraperUpdates.lastSuccessAt = Date.now();
    }
    updateScraper(id, scraperUpdates as any);

    // If validation says shouldHeal, trigger healing in background
    if (validation.shouldHeal && !scriptResult.error) {
      log.info(`Scraper ${id}: validation triggered auto-heal`);
      healScraper(id, ctx.tenantId).catch(err => {
        log.error(`Scraper ${id}: auto-heal error: ${err.message}`);
      });
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      runId,
      scraperId: id,
      status: runStatus,
      itemCount,
      data: output,
      error: scriptResult.error || null,
      validation: {
        valid: validation.valid,
        issues: validation.issues,
        shouldHeal: validation.shouldHeal,
      },
      duration: scriptResult.duration,
      llmCalls: scriptResult.llmCalls || 0,
      cacheHits: scriptResult.cacheHits || 0,
    }));
  } catch (err: any) {
    const status = err.message === 'Request body too large' ? 413
      : err.message === 'Invalid JSON' ? 400 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// POST /scraper/:id/heal — Force trigger healing
// ---------------------------------------------------------------------------

export async function handleScraperHeal(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    if (scraper.status === 'generating' || scraper.status === 'healing') {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: `Scraper is already in "${scraper.status}" state`,
        status: scraper.status,
      }));
      return;
    }

    // Trigger heal in background
    healScraper(id, ctx.tenantId).catch(err => {
      log.error(`Scraper ${id}: heal error: ${err.message}`);
    });

    log.info(`Scraper ${id}: manual heal triggered by tenant ${ctx.tenantId}`);

    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ scraperId: id, status: 'healing' }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// GET /scraper/:id/strategy — Get current strategy
// ---------------------------------------------------------------------------

export async function handleScraperStrategy(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      scraperId: id,
      strategyId: scraper.strategyId,
      strategy: scraper.strategy,
      validateFn: scraper.validateFn,
      analysis: scraper.analysis,
    }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// PUT /scraper/:id/strategy — Update strategy manually
// ---------------------------------------------------------------------------

export async function handleScraperStrategyUpdate(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    const body = await readBody(req);
    const { strategy, validateFn } = body;

    if (!strategy || typeof strategy !== 'string' || !strategy.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing or empty "strategy" field' }));
      return;
    }

    const strategyId = generateStrategyId();

    // Update scraper with new strategy
    updateScraper(id, {
      strategyId,
      strategy: strategy.trim(),
      validateFn: validateFn || scraper.validateFn || undefined,
      status: 'active',
    });

    // Save to strategy history
    saveStrategy({
      scraperId: id,
      strategyId,
      strategy: strategy.trim(),
      validateFn: validateFn || scraper.validateFn || undefined,
      reason: 'manual_edit',
    });

    log.info(`Scraper ${id}: strategy manually updated to ${strategyId}`);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      scraperId: id,
      strategyId,
      status: 'active',
    }));
  } catch (err: any) {
    const status = err.message === 'Request body too large' ? 413
      : err.message === 'Invalid JSON' ? 400 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// GET /scraper/:id/strategy/history — Strategy version history
// ---------------------------------------------------------------------------

export async function handleScraperStrategyHistory(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    const strategies = listStrategies(id);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ scraperId: id, strategies }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// GET /scraper/:id/runs — Run history
// ---------------------------------------------------------------------------

export async function handleScraperRuns(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, id: string,
): Promise<void> {
  try {
    const scraper = getScraper(id);
    if (!scraper) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scraper not found' }));
      return;
    }
    if (scraper.tenantId !== ctx.tenantId) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Access denied' }));
      return;
    }

    const limit = parseInt(ctx.url.searchParams.get('limit') || '') || 20;
    const runs = listRuns(id, Math.min(limit, 100));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ scraperId: id, runs }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// GET /admin/scraper/cache — Cache statistics
// ---------------------------------------------------------------------------

export async function handleAdminCacheStats(
  req: IncomingMessage, res: ServerResponse,
): Promise<void> {
  try {
    const stats = getCacheStats();

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stats));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ---------------------------------------------------------------------------
// DELETE /admin/scraper/cache — Clear cache
// ---------------------------------------------------------------------------

export async function handleAdminCacheClear(
  req: IncomingMessage, res: ServerResponse,
): Promise<void> {
  try {
    const count = clearCache();

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ cleared: count }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}
