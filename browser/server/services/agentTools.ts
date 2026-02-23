/**
 * Agent Tools
 * Vercel AI SDK tool definitions for browser automation.
 * Ref-based element targeting via CDP (backendNodeId → coordinates → Input events).
 */

import { tool } from 'ai';
import { z } from 'zod';
import type { Page } from 'playwright-core';
import { getEnrichedSnapshot } from './snapshotBuilder.js';
import { getContent } from './contentExtractor.js';
import { createLogger } from './logger.js';
import type { EnrichedSnapshotResult } from './types.js';

const log = createLogger('AgentTools');

// --- Types ---

interface RefEntry {
  role: string;
  name: string;
  value: string;
  nodeId: string;
  backendDOMNodeId: number;
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface ToolContext {
  page: Page;
  tenantId: string;
  sessionId: string;
}

// --- Helpers ---

function resolveRef(ref: string, refMap: Map<string, RefEntry>): RefEntry {
  const entry = refMap.get(ref);
  if (!entry) {
    const available = [...refMap.keys()].slice(0, 20).join(', ');
    throw new Error(
      `Element "${ref}" not found. The page may have changed. ` +
      `Take a new snapshot() to see current elements. ` +
      `Available refs: ${available}`,
    );
  }
  return entry;
}

async function clickByRef(page: Page, ref: string, refMap: Map<string, RefEntry>): Promise<string> {
  const entry = resolveRef(ref, refMap);
  const cdp = await page.context().newCDPSession(page);
  try {
    const box = await cdp.send('DOM.getBoxModel', { backendNodeId: entry.backendDOMNodeId });
    const quad = box.model.content;
    // Content quad is [x1,y1, x2,y2, x3,y3, x4,y4] — compute center
    const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
    const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;

    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button: 'left', clickCount: 1,
    });
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button: 'left', clickCount: 1,
    });

    // Wait for page reaction
    await new Promise(r => setTimeout(r, 300));
    const label = entry.name ? `[${entry.role}] '${entry.name}'` : `[${entry.role}]`;
    return `Clicked ${label} at (${Math.round(x)}, ${Math.round(y)})`;
  } catch (err: any) {
    throw new Error(`Failed to click "${ref}": ${err.message}. Try taking a new snapshot().`);
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function typeByRef(
  page: Page, ref: string, text: string,
  clear: boolean, submit: boolean, refMap: Map<string, RefEntry>,
): Promise<string> {
  const entry = resolveRef(ref, refMap);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.focus', { backendNodeId: entry.backendDOMNodeId });
  } catch (err: any) {
    throw new Error(`Failed to focus "${ref}": ${err.message}. Try taking a new snapshot().`);
  } finally {
    await cdp.detach().catch(() => {});
  }

  if (clear) {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
  }

  await page.keyboard.type(text, { delay: 30 });

  if (submit) {
    await page.keyboard.press('Enter');
    await new Promise(r => setTimeout(r, 300));
  }

  const label = entry.name ? `[${entry.role}] '${entry.name}'` : `[${entry.role}]`;
  return `Typed "${text}" into ${label}${submit ? ' and submitted' : ''}`;
}

async function selectByRef(
  page: Page, ref: string, value: string, refMap: Map<string, RefEntry>,
): Promise<string> {
  const entry = resolveRef(ref, refMap);
  const cdp = await page.context().newCDPSession(page);
  try {
    // Resolve to a JS handle and use page.selectOption
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: entry.backendDOMNodeId });
    const objectId = object.objectId!;
    // Select by value or label text
    await cdp.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function(val) {
        for (const opt of this.options) {
          if (opt.value === val || opt.textContent.trim() === val) {
            opt.selected = true;
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return opt.textContent.trim();
          }
        }
        throw new Error('Option not found: ' + val);
      }`,
      arguments: [{ value }],
    });
    const label = entry.name ? `[${entry.role}] '${entry.name}'` : `[${entry.role}]`;
    return `Selected "${value}" in ${label}`;
  } catch (err: any) {
    throw new Error(`Failed to select "${value}" in "${ref}": ${err.message}`);
  } finally {
    await cdp.detach().catch(() => {});
  }
}

// --- Tool Factory ---

export function createAgentTools(ctx: ToolContext) {
  let currentRefMap: Map<string, RefEntry> = new Map();
  let currentSnapshotVersion = 0;

  async function takeSnapshot(mode?: 'viewport' | 'full' | 'interactive'): Promise<string> {
    const result: EnrichedSnapshotResult = await getEnrichedSnapshot(ctx.page, {
      mode: mode || 'viewport',
    });
    currentRefMap = result.refMap as Map<string, RefEntry>;
    currentSnapshotVersion++;

    const interactiveCount = result.refMap.size;
    return [
      `URL: ${result.meta.url}`,
      `Title: ${result.meta.title}`,
      `Interactive elements: ${interactiveCount}`,
      '',
      result.snapshot,
    ].join('\n');
  }

  return {
    snapshot: tool({
      description:
        'Get an accessibility tree snapshot of the current page. ' +
        'Returns interactive elements with ref IDs (e1, e2, ...) you can use with click(), type(), select_option(). ' +
        'Use mode="interactive" for a compact list of only actionable elements.',
      inputSchema: z.object({
        mode: z.enum(['viewport', 'full', 'interactive']).optional()
          .describe('viewport=visible area (default), full=entire page, interactive=refs only'),
      }),
      execute: async ({ mode }) => {
        return takeSnapshot(mode);
      },
    }),

    navigate: tool({
      description:
        'Navigate to a URL. Waits for page load and returns an accessibility snapshot. ' +
        'Use for going to websites or following URLs.',
      inputSchema: z.object({
        url: z.string().describe('Full URL including protocol (e.g., https://example.com)'),
      }),
      execute: async ({ url }) => {
        try {
          await ctx.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        } catch (err: any) {
          return `Navigation failed: ${err.message}. Check the URL and try again.`;
        }
        return `Navigated to ${ctx.page.url()}\n\n` + await takeSnapshot();
      },
    }),

    click: tool({
      description:
        'Click an interactive element by its ref ID from the accessibility snapshot (e.g., "e5"). ' +
        'Use for buttons, links, checkboxes, tabs, and any clickable element. ' +
        'The ref must come from the most recent snapshot.',
      inputSchema: z.object({
        ref: z.string().describe('Element reference ID (e.g., "e5")'),
      }),
      execute: async ({ ref }) => {
        const msg = await clickByRef(ctx.page, ref, currentRefMap);
        return msg + '\n\n' + await takeSnapshot();
      },
    }),

    type: tool({
      description:
        'Type text into an input field by its ref ID. ' +
        'By default clears the field first. Set submit=true to press Enter after typing.',
      inputSchema: z.object({
        ref: z.string().describe('Element reference ID for the input field'),
        text: z.string().describe('Text to type'),
        clear: z.boolean().optional().describe('Clear existing text first (default: true)'),
        submit: z.boolean().optional().describe('Press Enter after typing (default: false)'),
      }),
      execute: async ({ ref, text, clear, submit }) => {
        const msg = await typeByRef(ctx.page, ref, text, clear !== false, submit === true, currentRefMap);
        return msg + '\n\n' + await takeSnapshot();
      },
    }),

    select_option: tool({
      description:
        'Select an option from a <select> dropdown by its ref ID. ' +
        'The value should match either the option value or the visible text.',
      inputSchema: z.object({
        ref: z.string().describe('Element reference ID for the select element'),
        value: z.string().describe('Value or visible text of the option to select'),
      }),
      execute: async ({ ref, value }) => {
        const msg = await selectByRef(ctx.page, ref, value, currentRefMap);
        return msg + '\n\n' + await takeSnapshot();
      },
    }),

    press_key: tool({
      description:
        'Press a keyboard key or combination. ' +
        'Examples: "Enter", "Tab", "Escape", "ArrowDown", "Control+a", "Control+c".',
      inputSchema: z.object({
        key: z.string().describe('Key name or combination (e.g., "Enter", "Control+a")'),
      }),
      execute: async ({ key }) => {
        await ctx.page.keyboard.press(key);
        await new Promise(r => setTimeout(r, 200));
        return `Pressed "${key}"\n\n` + await takeSnapshot();
      },
    }),

    scroll: tool({
      description:
        'Scroll the page up or down. Use when content is below the visible viewport. ' +
        'The snapshot shows scroll hints like "--- scrollable: Npx below ---".',
      inputSchema: z.object({
        direction: z.enum(['up', 'down']).describe('Scroll direction'),
        amount: z.number().optional().describe('Pixels to scroll (default: viewport height)'),
      }),
      execute: async ({ direction, amount }) => {
        const viewport = ctx.page.viewportSize() || { height: 800 };
        const delta = amount || viewport.height * 0.8;
        const scrollY = direction === 'down' ? delta : -delta;
        await ctx.page.mouse.wheel(0, scrollY);
        await new Promise(r => setTimeout(r, 300));
        return `Scrolled ${direction} ${Math.round(Math.abs(scrollY))}px\n\n` + await takeSnapshot();
      },
    }),

    wait: tool({
      description:
        'Wait for a specified duration. Use after actions that trigger dynamic content loading. Max 10 seconds.',
      inputSchema: z.object({
        ms: z.number().describe('Milliseconds to wait (max 10000)'),
      }),
      execute: async ({ ms }) => {
        const waitMs = Math.min(Math.max(ms, 0), 10000);
        await new Promise(r => setTimeout(r, waitMs));
        return `Waited ${waitMs}ms`;
      },
    }),

    go_back: tool({
      description:
        'Navigate back in browser history. Returns a fresh accessibility snapshot.',
      inputSchema: z.object({}),
      execute: async () => {
        await ctx.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        return `Navigated back to ${ctx.page.url()}\n\n` + await takeSnapshot();
      },
    }),

    extract_content: tool({
      description:
        'Extract page content in a specific format. Use to READ content rather than interact. ' +
        'For interaction, use snapshot() instead. ' +
        'Formats: markdown (article text), html (raw), json (structured), links (all URLs).',
      inputSchema: z.object({
        format: z.enum(['markdown', 'html', 'json', 'links'])
          .describe('Output format'),
        scope: z.enum(['article', 'full']).optional()
          .describe('article=main content only (default), full=entire page'),
      }),
      execute: async ({ format, scope }) => {
        const result = await getContent(ctx.page, { format, scope: scope || 'article' });
        return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      },
    }),

    think: tool({
      description:
        'Express your current reasoning, strategy, or reaction before taking an action. ' +
        'Use this to think through complex decisions, explain your approach, or note something interesting. ' +
        'This does NOT count as a browser action — use it freely when you need to reason.',
      inputSchema: z.object({
        message: z.string().describe('Your current thought, reasoning, or observation'),
        emotion: z.enum([
          'curious', 'confident', 'focused', 'confused',
          'hopeful', 'satisfied', 'concerned', 'determined', 'surprised',
        ]).describe('Your current emotional state'),
      }),
      execute: async () => 'Noted.',
    }),

    done: tool({
      description:
        'Signal that the task is complete. Provide your FULL, detailed answer — not a summary. ' +
        'Include all requested data, content, findings, or results in full. ' +
        'If asked for jokes, include the jokes. If asked for prices, include the prices. ' +
        'The result field is shown directly to the user as the final output.',
      inputSchema: z.object({
        result: z.string().describe('Your FULL, complete answer with all requested content — not a summary'),
      }),
      execute: async ({ result }) => {
        return result;
      },
    }),
  };
}
