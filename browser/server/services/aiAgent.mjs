/**
 * AI Agent
 * Wraps Playwright with LLM-powered natural language control.
 * Uses accessibility snapshots for compact page representation,
 * an observe→think→act loop, and caches generated Playwright code for replay.
 */

import OpenAI from 'openai';
import crypto from 'crypto';
import { getCached, setCached, invalidate } from './aiCache.mjs';

const MAX_STEPS = parseInt(process.env.AI_MAX_STEPS || '15');
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o';
const TASK_TTL_MS = 5 * 60 * 1000; // Auto-cleanup completed tasks after 5 minutes

// --- Task Store ---
const tasks = new Map();

export function createTask(instruction, url) {
  const id = 'task_' + crypto.randomBytes(6).toString('hex');
  const task = {
    id,
    status: 'running',
    instruction,
    url: url || null,
    steps: [],
    result: null,
    cached: false,
    error: null,
    duration: 0,
    startedAt: Date.now(),
    _cancelled: false,
  };
  tasks.set(id, task);
  return task;
}

export function getTask(id) {
  const task = tasks.get(id);
  if (!task) return null;
  // Update duration for running tasks
  if (task.status === 'running') {
    task.duration = Date.now() - task.startedAt;
  }
  return task;
}

export function cancelTask(id) {
  const task = tasks.get(id);
  if (!task || task.status !== 'running') return false;
  task._cancelled = true;
  task.status = 'failed';
  task.error = 'Cancelled by user';
  task.duration = Date.now() - task.startedAt;
  scheduleCleanup(id);
  return true;
}

function scheduleCleanup(id) {
  setTimeout(() => tasks.delete(id), TASK_TTL_MS);
}

// Lazy-loaded LLM client
let llmClient = null;

function getLlmClient() {
  if (llmClient) return llmClient;

  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY not set. Add it to your .env file.');
  }

  // Works with OpenAI and any OpenAI-compatible API (e.g. Anthropic via proxy, local LLMs)
  llmClient = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    baseURL: process.env.OPENAI_BASE_URL || undefined,
  });
  return llmClient;
}

// Reset client on config change
export function resetLlmClient() {
  llmClient = null;
}

/**
 * Tool definitions for LLM function calling.
 */
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'click',
      description: 'Click on an element identified by its ref ID from the accessibility snapshot.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref ID (e.g. "e12")' },
          description: { type: 'string', description: 'What you are clicking and why' },
        },
        required: ['ref', 'description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type',
      description: 'Clear an input field and type new text into it.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'Element ref ID of the input field' },
          text: { type: 'string', description: 'Text to type' },
          pressEnter: { type: 'boolean', description: 'Press Enter after typing (default false)' },
        },
        required: ['ref', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate',
      description: 'Navigate to a URL.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The URL to navigate to' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: 'Scroll the page up or down.',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction' },
          amount: { type: 'number', description: 'Pixels to scroll (default 500)' },
        },
        required: ['direction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'extract',
      description: 'Extract structured data from the current page based on an instruction. Use this when the user wants data returned.',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string', description: 'What data to extract from the page' },
          data: { description: 'The extracted data (any JSON type: object, array, string, number, etc.)' },
        },
        required: ['instruction', 'data'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'done',
      description: 'Signal that the task is complete. Return the final result.',
      parameters: {
        type: 'object',
        properties: {
          result: { description: 'The final result to return to the user (any JSON type)' },
          summary: { type: 'string', description: 'Brief summary of what was accomplished' },
        },
        required: ['summary'],
      },
    },
  },
];

const SYSTEM_PROMPT = `You are a browser automation agent. You control a web browser by calling tools.

You receive an accessibility snapshot of the current page. Each interactive element has a ref ID (e.g. "e1", "e2").

## Rules
- Use the ref IDs from the snapshot to identify elements for click/type actions.
- Call ONE tool at a time, then wait for the result before deciding the next step.
- When extracting data, gather the data from the snapshot and call "extract" with the structured data.
- If a page needs to load after navigation or clicking, you'll get a fresh snapshot automatically.
- Be precise with selectors. If an element isn't in the snapshot, try scrolling or navigating.
- For search tasks: navigate to the site, find the search input, type the query, press Enter.
- Keep actions minimal — don't do unnecessary steps.

## IMPORTANT: Completion
- When the task is fully complete, you MUST call "done" with a result and summary.
- If you have extracted data, call "done" (or "extract") immediately — do NOT continue with more actions.
- If the task is impossible (e.g. page not found, element doesn't exist after trying), call "done" with a summary explaining why it cannot be completed.
- NEVER repeat the same action more than twice. If an action isn't working, try a different approach or call "done".`;

/**
 * Get accessibility snapshot via CDP and assign ref IDs.
 * Uses CDP's Accessibility.getFullAXTree since page.accessibility.snapshot()
 * is not available on CDP-connected pages.
 * Returns { tree: string, refMap: Map<string, object> }
 */
async function getSnapshot(page) {
  // Use CDP session to get accessibility tree
  const cdpSession = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdpSession.send('Accessibility.getFullAXTree');

    if (!nodes || nodes.length === 0) {
      return { tree: '(empty page — no accessible elements)', refMap: new Map() };
    }

    // Build a tree from flat node list
    const nodeMap = new Map();
    for (const node of nodes) {
      nodeMap.set(node.nodeId, node);
    }

    // Filter to interesting nodes (interactive + text content)
    const interestingRoles = new Set([
      'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox',
      'option', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton',
      'tab', 'tablist', 'menu', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
      'heading', 'img', 'dialog', 'alertdialog', 'alert',
      'navigation', 'main', 'form', 'search', 'banner', 'contentinfo',
      'tree', 'treeitem', 'grid', 'row', 'cell', 'columnheader', 'rowheader',
    ]);

    const refMap = new Map();
    let refCounter = 0;
    const lines = [];

    for (const node of nodes) {
      const role = node.role?.value;
      const name = node.name?.value;
      const value = node.value?.value;

      // Skip ignored, none, or generic nodes without names
      if (!role || role === 'none' || role === 'generic' || role === 'InlineTextBox') continue;
      if (role === 'StaticText' && !name) continue;

      // Include nodes with interesting roles, or StaticText with substantial content
      const isInteresting = interestingRoles.has(role);
      const isSubstantialText = role === 'StaticText' && name && name.length > 2;

      if (!isInteresting && !isSubstantialText) continue;

      const ref = `e${++refCounter}`;
      refMap.set(ref, { role, name, value, nodeId: node.nodeId, backendDOMNodeId: node.backendDOMNodeId });

      const parts = [ref + ':'];
      parts.push(`[${role}]`);
      if (name) parts.push(`"${name}"`);
      if (value) parts.push(`value="${value}"`);

      // Check properties
      if (node.properties) {
        for (const prop of node.properties) {
          if (prop.name === 'checked' && prop.value?.value === 'true') parts.push('(checked)');
          if (prop.name === 'disabled' && prop.value?.value === true) parts.push('(disabled)');
          if (prop.name === 'expanded') parts.push(prop.value?.value ? '(expanded)' : '(collapsed)');
          if (prop.name === 'pressed' && prop.value?.value === 'true') parts.push('(pressed)');
        }
      }

      lines.push(parts.join(' '));
    }

    if (lines.length === 0) {
      return { tree: '(no interesting accessible elements found)', refMap: new Map() };
    }

    return { tree: lines.join('\n'), refMap };
  } finally {
    await cdpSession.detach().catch(() => {});
  }
}

/**
 * Resolve a ref ID to a Playwright locator.
 * Uses the accessible role and name from the CDP snapshot to build a robust locator.
 */
function resolveRef(page, ref, refMap) {
  const node = refMap.get(ref);
  if (!node) throw new Error(`Unknown ref: ${ref}`);

  const { role, name } = node;

  // Map CDP accessibility roles to Playwright ARIA roles
  const roleMap = {
    'textbox': 'textbox',
    'searchbox': 'searchbox',
    'button': 'button',
    'link': 'link',
    'checkbox': 'checkbox',
    'radio': 'radio',
    'combobox': 'combobox',
    'option': 'option',
    'tab': 'tab',
    'heading': 'heading',
    'menuitem': 'menuitem',
    'switch': 'switch',
    'slider': 'slider',
    'spinbutton': 'spinbutton',
    'treeitem': 'treeitem',
    'listbox': 'listbox',
    'dialog': 'dialog',
    'img': 'img',
    'cell': 'cell',
    'row': 'row',
    'columnheader': 'columnheader',
    'rowheader': 'rowheader',
  };

  const playwrightRole = roleMap[role];

  // Try role-based locator first (most robust)
  if (playwrightRole && name) {
    return page.getByRole(playwrightRole, { name, exact: false });
  }
  if (name) {
    return page.getByText(name, { exact: false }).first();
  }

  throw new Error(`Cannot resolve ref ${ref} (role=${role}): no name available for locator`);
}

/**
 * Execute a single action from the LLM.
 * Returns { result, done } where done signals task completion.
 */
async function executeAction(page, toolName, args, refMap) {
  switch (toolName) {
    case 'click': {
      const locator = resolveRef(page, args.ref, refMap);
      await locator.click({ timeout: 5000 });
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      return { result: `Clicked: ${args.description}` };
    }

    case 'type': {
      const locator = resolveRef(page, args.ref, refMap);
      await locator.fill(args.text, { timeout: 5000 });
      if (args.pressEnter) {
        await page.keyboard.press('Enter');
        await page.waitForLoadState('domcontentloaded').catch(() => {});
      }
      return { result: `Typed "${args.text}"${args.pressEnter ? ' + Enter' : ''}` };
    }

    case 'navigate': {
      await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      return { result: `Navigated to ${args.url}` };
    }

    case 'scroll': {
      const amount = args.amount || 500;
      const dir = args.direction === 'up' ? -amount : amount;
      await page.evaluate((y) => window.scrollBy(0, y), dir);
      await new Promise(r => setTimeout(r, 300));
      return { result: `Scrolled ${args.direction} ${amount}px` };
    }

    case 'extract': {
      return { result: args.data, done: true };
    }

    case 'done': {
      return { result: args.result ?? args.summary, done: true };
    }

    default:
      throw new Error(`Unknown action: ${toolName}`);
  }
}

/**
 * Ask the LLM what to do next given the page snapshot and conversation history.
 * Uses OpenAI function calling for structured output.
 */
async function askLlm(snapshot, instruction, history) {
  const client = getLlmClient();

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    {
      role: 'user',
      content: `## Current page accessibility snapshot:\n\`\`\`\n${snapshot}\n\`\`\`\n\n## Task: ${instruction}`,
    },
  ];

  const response = await client.chat.completions.create({
    model: AI_MODEL,
    messages,
    tools: TOOLS,
    tool_choice: 'required',
  });

  const choice = response.choices[0];
  const toolCall = choice.message.tool_calls?.[0];

  if (!toolCall) {
    // LLM responded with text instead of a tool call
    return {
      text: choice.message.content,
      toolName: null,
      args: null,
      message: choice.message,
    };
  }

  return {
    toolName: toolCall.function.name,
    args: JSON.parse(toolCall.function.arguments),
    message: choice.message,
    toolCallId: toolCall.id,
  };
}

/**
 * Ask LLM to generate reusable Playwright code for caching.
 */
async function generateCode(instruction, steps, pageUrl) {
  const client = getLlmClient();

  const stepsDescription = steps
    .map((s, i) => `${i + 1}. ${s.action}: ${JSON.stringify(s.args)} → ${JSON.stringify(s.result)}`)
    .join('\n');

  const response = await client.chat.completions.create({
    model: AI_MODEL,
    messages: [
      {
        role: 'system',
        content: `You are a Playwright code generator. Given a task description and the steps that were taken to accomplish it, generate clean reusable Playwright code.

Rules:
- The code runs inside an async function with \`page\` available (already connected).
- Use robust selectors: page.getByRole(), page.getByText(), page.getByLabel() — NOT fragile CSS selectors.
- The code should return the final result as the last expression.
- Do NOT include imports, browser.connect(), or page creation — just the automation steps.
- Use await for all Playwright calls.
- Handle reasonable waits (waitForLoadState, small delays after clicks).
- If data extraction is needed, return structured data.
- Output ONLY the JavaScript code, no markdown fences or explanation.`,
      },
      {
        role: 'user',
        content: `Task: "${instruction}"\nStarting URL: ${pageUrl}\n\nSteps performed:\n${stepsDescription}\n\nGenerate reusable Playwright code:`,
      },
    ],
  });

  return response.choices[0].message.content.trim();
}

/**
 * Check if the last N actions are identical (same tool + same args).
 */
function isDuplicateAction(steps, toolName, args, threshold = 3) {
  if (steps.length < threshold - 1) return false;
  const key = toolName + ':' + JSON.stringify(args);
  const recent = steps.slice(-(threshold - 1));
  return recent.every(s => (s.action + ':' + JSON.stringify(s.args)) === key);
}

/**
 * Main entry point: run an AI-powered task on a page.
 *
 * @param {import('playwright-core').Page} page - Playwright page
 * @param {string} instruction - Natural language instruction
 * @param {object} [options]
 * @param {number} [options.timeout=60000] - Max execution time
 * @param {boolean} [options.noCache=false] - Skip cache lookup
 * @param {string} [options.taskId] - Task ID for real-time updates via task store
 * @returns {{ result: any, steps: Array, cached: boolean, error?: string, duration: number }}
 */
export async function runAiTask(page, instruction, options = {}) {
  const { timeout = 60000, noCache = false, taskId } = options;
  const startTime = Date.now();
  const task = taskId ? tasks.get(taskId) : null;
  const steps = task ? task.steps : [];

  // Helper to finalize task state
  function finalize(result, error, cached = false) {
    const output = {
      result,
      steps,
      cached,
      error: error || undefined,
      duration: Date.now() - startTime,
    };
    if (task) {
      task.result = result;
      task.error = error || null;
      task.cached = cached;
      task.status = error ? 'failed' : 'completed';
      task.duration = Date.now() - startTime;
      scheduleCleanup(taskId);
    }
    return output;
  }

  // Determine domain for caching
  let domain = 'unknown';
  try {
    const currentUrl = page.url();
    if (currentUrl && currentUrl !== 'about:blank') {
      domain = new URL(currentUrl).hostname;
    }
  } catch {}

  // --- Cache check ---
  if (!noCache) {
    const cached = getCached(domain, instruction);
    if (cached) {
      try {
        console.log(`[AI] Cache hit for "${instruction}" on ${domain}`);
        const fn = new Function('page', `return (async () => { ${cached.code} })();`);
        const result = await Promise.race([
          fn(page),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Cached script timeout')), timeout)),
        ]);
        steps.push({ action: 'cached-replay', args: {}, result: 'Replayed cached code', timestamp: Date.now() });
        return finalize(result, null, true);
      } catch (err) {
        console.log(`[AI] Cache replay failed, invalidating: ${err.message}`);
        invalidate(domain, instruction);
        // Fall through to LLM
      }
    }
  }

  // --- Observe → Think → Act loop ---
  console.log(`[AI] Starting task: "${instruction}"`);
  const history = [];
  let lastResult = null;

  for (let step = 0; step < MAX_STEPS; step++) {
    // Check cancellation
    if (task && task._cancelled) {
      return finalize(lastResult, 'Cancelled by user');
    }

    // Check timeout
    if (Date.now() - startTime > timeout) {
      if (task) task.status = 'timeout';
      const output = finalize(lastResult, `Task timed out after ${timeout}ms`);
      if (task) task.status = 'timeout'; // Override finalize's 'failed'
      return output;
    }

    // OBSERVE: get page snapshot
    const { tree, refMap } = await getSnapshot(page);

    // THINK: ask LLM
    let llmResponse;
    try {
      llmResponse = await askLlm(tree, instruction, history);
    } catch (err) {
      return finalize(lastResult, `LLM error: ${err.message}`);
    }

    // No tool call — LLM just responded with text
    if (!llmResponse.toolName) {
      steps.push({ action: 'message', args: {}, result: llmResponse.text, timestamp: Date.now() });
      return finalize(llmResponse.text, null);
    }

    const { toolName, args, message, toolCallId } = llmResponse;
    console.log(`[AI] Step ${step + 1}: ${toolName}(${JSON.stringify(args)})`);

    // Duplicate action detection — if 3 identical actions in a row, stop
    if (isDuplicateAction(steps, toolName, args, 3)) {
      console.log(`[AI] Duplicate action detected (${toolName}), stopping with last result`);
      return finalize(lastResult, `Stopped: repeated action "${toolName}" 3 times with same arguments`);
    }

    // ACT: execute the action
    let actionResult;
    try {
      actionResult = await executeAction(page, toolName, args, refMap);
    } catch (err) {
      console.log(`[AI] Action failed: ${err.message}`);
      // Feed error back to LLM for recovery
      history.push(message);
      history.push({
        role: 'tool',
        tool_call_id: toolCallId,
        content: `Error: ${err.message}. Try a different approach.`,
      });
      steps.push({ action: toolName, args, result: `Error: ${err.message}`, timestamp: Date.now() });
      continue;
    }

    steps.push({ action: toolName, args, result: actionResult.result, timestamp: Date.now() });
    lastResult = actionResult.result;

    // Add to conversation history
    history.push(message);
    history.push({
      role: 'tool',
      tool_call_id: toolCallId,
      content: typeof actionResult.result === 'string'
        ? actionResult.result
        : JSON.stringify(actionResult.result),
    });

    // Task complete
    if (actionResult.done) {
      // Update domain after navigation
      try {
        const finalUrl = page.url();
        if (finalUrl && finalUrl !== 'about:blank') {
          domain = new URL(finalUrl).hostname;
        }
      } catch {}

      // Generate and cache reusable code (fire and forget)
      if (steps.length > 0) {
        generateCode(instruction, steps, page.url())
          .then(code => {
            setCached(domain, instruction, code);
            console.log(`[AI] Cached generated code for "${instruction}" on ${domain}`);
          })
          .catch(err => console.log(`[AI] Code generation failed (non-critical): ${err.message}`));
      }

      return finalize(lastResult, null);
    }
  }

  return finalize(lastResult, `Task did not complete within ${MAX_STEPS} steps`);
}
