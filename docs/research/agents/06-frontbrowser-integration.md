# 06 — FrontBrowser AI Agent Integration Proposal

> Concrete design for adding autonomous AI agent capabilities to FrontBrowser v3.
> Date: 2026-02-22

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Architecture Overview](#2-architecture-overview)
3. [New Service Files](#3-new-service-files)
4. [New API Endpoints](#4-new-api-endpoints)
5. [Integration with Existing Services](#5-integration-with-existing-services)
6. [Configuration](#6-configuration)
7. [Data Flow Examples](#7-data-flow-examples)
8. [Streaming and Real-time Updates](#8-streaming-and-real-time-updates)
9. [Agent State Persistence](#9-agent-state-persistence)
10. [Dashboard Integration](#10-dashboard-integration)
11. [Security Considerations](#11-security-considerations)
12. [Implementation Roadmap](#12-implementation-roadmap)
13. [Research Sources](#13-research-sources)

---

## 1. Executive Summary

This proposal integrates an autonomous AI agent system into FrontBrowser's existing multi-tenant browser automation platform. The agent receives natural language instructions, decomposes them into a sequence of browser actions, executes those actions through the existing `scriptRunner` and `contentExtractor` services, and streams real-time progress to the client via Server-Sent Events (SSE).

### Design Principles

- **Reuse over rewrite.** The agent calls existing services (`scriptRunner.ts`, `contentExtractor.ts`, `sessionManager.ts`) rather than duplicating browser control logic.
- **Observe-Think-Act loop.** Each agent step follows the ReAct (Reasoning + Acting) pattern: observe the page state, reason about what to do next, execute an action, observe the result, repeat.
- **Multi-model routing.** A model router dispatches each sub-task to the most cost-effective model: large models for planning and complex reasoning, small models for content extraction and simple decisions.
- **Tenant isolation.** Agent tasks run within the existing per-tenant browser isolation boundary. Each agent task is scoped to a tenant's API key and optional session.
- **Streaming-first.** All agent endpoints support SSE streaming so clients see thinking, actions, and results in real time.

### What Gets Added

| Component | File | Purpose |
|-----------|------|---------|
| Agent orchestrator | `services/agentOrchestrator.ts` | Main Observe-Think-Act loop, step execution, task lifecycle |
| Agent tools | `services/agentTools.ts` | Tool definitions the LLM can call (navigate, click, extract, etc.) |
| Model router | `services/modelRouter.ts` | Per-task model selection and API abstraction |
| Agent store | `services/agentStore.ts` | SQLite persistence for task state and conversation history |
| Agent routes | `routes/agent.ts` | HTTP + SSE endpoints for agent interaction |

---

## 2. Architecture Overview

### High-Level Flow

```
Client                    FrontBrowser                         LLM Provider
  |                          |                                     |
  |  POST /agent/run         |                                     |
  |  { instruction, ... }    |                                     |
  |------------------------->|                                     |
  |                          |                                     |
  |  GET /agent/stream/:id   |  (SSE connection)                  |
  |<-------------------------|                                     |
  |                          |                                     |
  |                          |-- Observe: get page state --------->|
  |                          |   (accessibility tree / screenshot) |
  |  event: observe          |                                     |
  |<-------------------------|                                     |
  |                          |                                     |
  |                          |-- Think: what action next? -------->|
  |                          |<--- tool_call: navigate, click -----|
  |  event: think            |                                     |
  |<-------------------------|                                     |
  |                          |                                     |
  |                          |-- Act: execute via scriptRunner     |
  |                          |   or contentExtractor               |
  |  event: action           |                                     |
  |<-------------------------|                                     |
  |                          |                                     |
  |                          |   ... repeat loop ...               |
  |                          |                                     |
  |  event: result           |                                     |
  |<-------------------------|                                     |
  |                          |                                     |
  |  event: done             |                                     |
  |<-------------------------|                                     |
```

### Where It Fits in the Existing Architecture

```
browser/server/
  index.ts                    # Add: import and wire agent routes
  routes/
    agent.ts                  # NEW: /agent/* route handlers
    helpers.ts                # Existing: reuse resolveApiKey, readBody, etc.
    scripts.ts                # Existing: /run, /ai/generate (unchanged)
  services/
    agentOrchestrator.ts      # NEW: main agent loop engine
    agentTools.ts             # NEW: tool definitions for LLM
    modelRouter.ts            # NEW: model selection + API abstraction
    agentStore.ts             # NEW: SQLite task/conversation persistence
    scriptRunner.ts           # Existing: agent calls runScript()
    contentExtractor.ts       # Existing: agent calls getContent() / getEnrichedSnapshot()
    sessionManager.ts         # Existing: agent calls getPage() / getOrCreateContext()
    aiService.ts              # Existing: script generation (unchanged, but modelRouter supersedes for agent)
    config.ts                 # Modify: add agent-specific env vars
    types.ts                  # Modify: add agent-related type definitions
```

---

## 3. New Service Files

### 3.1 `services/agentOrchestrator.ts` — Main Agent Loop

This is the core of the system. It implements the Observe-Think-Act loop.

```typescript
/**
 * Agent Orchestrator
 * Implements the ReAct (Reasoning + Acting) loop for autonomous browser tasks.
 * Each step: Observe page state -> Think (LLM decides action) -> Act (execute tool) -> Repeat
 */

import { EventEmitter } from 'events';
import { getPage, getOrCreateContext } from './sessionManager.js';
import { getContent, getEnrichedSnapshot } from './contentExtractor.js';
import { runScript } from './scriptRunner.js';
import { executeTools, TOOL_DEFINITIONS } from './agentTools.js';
import { routeCompletion } from './modelRouter.js';
import { saveTask, updateTaskStep, loadTask, loadTaskSteps, completeTask } from './agentStore.js';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { Page } from 'playwright-core';
import type {
  AgentTask, AgentStep, AgentEvent, AgentToolCall,
  AgentTaskStatus, AgentRunOptions
} from './types.js';

const log = createLogger('Agent');
const MAX_STEPS = 25;  // Safety limit per task
const STEP_TIMEOUT_MS = 60_000;

// Active tasks keyed by taskId — holds the EventEmitter for SSE streaming
const activeTasks = new Map<string, {
  task: AgentTask;
  emitter: EventEmitter;
  abortController: AbortController;
}>();

export function getTaskEmitter(taskId: string): EventEmitter | null {
  return activeTasks.get(taskId)?.emitter || null;
}

export function getTaskStatus(taskId: string): AgentTask | null {
  const active = activeTasks.get(taskId);
  if (active) return active.task;
  return loadTask(taskId);
}

export function abortTask(taskId: string): boolean {
  const active = activeTasks.get(taskId);
  if (!active) return false;
  active.abortController.abort();
  return true;
}

export async function startAgentTask(options: AgentRunOptions): Promise<AgentTask> {
  const { instruction, tenantId, sessionId = 'agent-default', vpn, taskId } = options;

  const task: AgentTask = {
    taskId,
    tenantId,
    sessionId,
    instruction,
    status: 'running',
    steps: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    result: null,
    error: null,
  };

  const emitter = new EventEmitter();
  const abortController = new AbortController();
  activeTasks.set(taskId, { task, emitter, abortController });

  // Persist initial task state
  saveTask(task);

  // Run the agent loop asynchronously (non-blocking)
  agentLoop(task, emitter, abortController.signal).catch((err) => {
    log.error(`Agent task ${taskId} failed: ${err.message}`);
    task.status = 'failed';
    task.error = err.message;
    task.updatedAt = Date.now();
    completeTask(taskId, 'failed', null, err.message);
    emit(emitter, { type: 'error', taskId, data: { message: err.message } });
    emit(emitter, { type: 'done', taskId, data: { status: 'failed' } });
  }).finally(() => {
    activeTasks.delete(taskId);
  });

  return task;
}

function emit(emitter: EventEmitter, event: AgentEvent): void {
  emitter.emit('event', event);
}

async function agentLoop(
  task: AgentTask,
  emitter: EventEmitter,
  signal: AbortSignal
): Promise<void> {
  const { tenantId, sessionId, instruction, taskId } = task;

  // Get a persistent page for this agent session
  const page = await getPage(tenantId, sessionId, { vpn: task.vpn });

  // Build conversation history for the LLM
  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: instruction },
  ];

  emit(emitter, {
    type: 'started',
    taskId,
    data: { instruction, sessionId },
  });

  let stepNumber = 0;

  while (stepNumber < MAX_STEPS) {
    if (signal.aborted) {
      task.status = 'aborted';
      task.updatedAt = Date.now();
      completeTask(taskId, 'aborted', null, 'Task aborted by user');
      emit(emitter, { type: 'done', taskId, data: { status: 'aborted' } });
      return;
    }

    stepNumber++;
    const step: AgentStep = {
      stepNumber,
      type: 'observe',
      startedAt: Date.now(),
      completedAt: 0,
      observation: null,
      thinking: null,
      toolCalls: [],
      toolResults: [],
      error: null,
    };

    // === OBSERVE ===
    // Get the current page state via accessibility tree (lightweight, LLM-friendly)
    try {
      const pageUrl = page.url();
      const pageTitle = await page.title();
      const { snapshot, refMap } = await getEnrichedSnapshot(page);

      step.observation = {
        url: pageUrl,
        title: pageTitle,
        snapshot: truncate(snapshot, 12000),
        elementCount: refMap.size,
      };

      emit(emitter, {
        type: 'observe',
        taskId,
        data: { stepNumber, url: pageUrl, title: pageTitle, snapshotLength: snapshot.length },
      });

      // Add observation to conversation
      messages.push({
        role: 'user',
        content: formatObservation(step.observation),
      });
    } catch (err: any) {
      step.error = `Observation failed: ${err.message}`;
      step.completedAt = Date.now();
      task.steps.push(step);
      updateTaskStep(taskId, step);
      emit(emitter, { type: 'error', taskId, data: { stepNumber, message: step.error } });
      continue;
    }

    // === THINK ===
    // Ask the LLM what to do next, with tool definitions
    step.type = 'think';
    let completion;
    try {
      completion = await routeCompletion({
        task: 'agent-reasoning',
        messages,
        tools: TOOL_DEFINITIONS,
        signal,
      });

      step.thinking = completion.reasoning || completion.content || null;

      emit(emitter, {
        type: 'think',
        taskId,
        data: {
          stepNumber,
          thinking: step.thinking,
          model: completion.model,
        },
      });
    } catch (err: any) {
      step.error = `Thinking failed: ${err.message}`;
      step.completedAt = Date.now();
      task.steps.push(step);
      updateTaskStep(taskId, step);
      emit(emitter, { type: 'error', taskId, data: { stepNumber, message: step.error } });
      break;
    }

    // Check if the agent wants to finish (no tool calls, just a final answer)
    if (!completion.toolCalls || completion.toolCalls.length === 0) {
      step.type = 'result';
      step.completedAt = Date.now();
      task.steps.push(step);
      updateTaskStep(taskId, step);

      task.status = 'completed';
      task.result = completion.content;
      task.updatedAt = Date.now();
      completeTask(taskId, 'completed', completion.content, null);

      emit(emitter, {
        type: 'result',
        taskId,
        data: { stepNumber, result: completion.content },
      });
      emit(emitter, { type: 'done', taskId, data: { status: 'completed' } });
      return;
    }

    // === ACT ===
    // Execute the tool calls the LLM requested
    step.type = 'action';
    step.toolCalls = completion.toolCalls;

    emit(emitter, {
      type: 'action',
      taskId,
      data: {
        stepNumber,
        toolCalls: completion.toolCalls.map((tc: AgentToolCall) => ({
          tool: tc.name,
          args: tc.arguments,
        })),
      },
    });

    try {
      const results = await executeTools(completion.toolCalls, {
        page,
        tenantId,
        sessionId,
        signal,
      });
      step.toolResults = results;

      // Add tool results to conversation
      messages.push({
        role: 'assistant',
        content: completion.content || '',
        // Tool calls are encoded in the provider-specific format by modelRouter
      });

      for (const result of results) {
        messages.push({
          role: 'tool',
          content: typeof result.output === 'string'
            ? result.output
            : JSON.stringify(result.output),
        });
      }

      emit(emitter, {
        type: 'tool_result',
        taskId,
        data: {
          stepNumber,
          results: results.map(r => ({
            tool: r.toolName,
            success: !r.error,
            summary: r.error || truncate(String(r.output), 200),
          })),
        },
      });
    } catch (err: any) {
      step.error = `Action failed: ${err.message}`;
      messages.push({
        role: 'user',
        content: `Tool execution error: ${err.message}. Please try a different approach.`,
      });
      emit(emitter, { type: 'error', taskId, data: { stepNumber, message: step.error } });
    }

    step.completedAt = Date.now();
    task.steps.push(step);
    updateTaskStep(taskId, step);
  }

  // Max steps reached
  if (task.status === 'running') {
    task.status = 'completed';
    task.result = `Reached maximum step limit (${MAX_STEPS}). Last page: ${page.url()}`;
    task.updatedAt = Date.now();
    completeTask(taskId, 'completed', task.result, null);
    emit(emitter, { type: 'result', taskId, data: { result: task.result } });
    emit(emitter, { type: 'done', taskId, data: { status: 'completed' } });
  }
}

function buildSystemPrompt(): string {
  return `You are an autonomous browser agent operating inside FrontBrowser.
You control a real Brave browser via Playwright. You can see pages through their accessibility tree
and interact with elements using reference IDs (e.g., e1, e2, e3).

## Your Capabilities (Tools)

You have the following tools available:

- **navigate(url)** — Navigate to a URL
- **click(ref)** — Click an interactive element by its reference ID (e.g., "e5")
- **type(ref, text)** — Type text into an input field by its reference ID
- **press_key(key)** — Press a keyboard key (e.g., "Enter", "Tab", "Escape")
- **scroll(direction, amount?)** — Scroll the page ("up" or "down", optional pixel amount)
- **extract_content(format?, scope?)** — Extract page content as markdown, HTML, JSON, or links
- **wait(ms)** — Wait for a specified number of milliseconds
- **screenshot()** — Take a screenshot of the current page (for your internal analysis)
- **go_back()** — Navigate back in browser history
- **select_option(ref, value)** — Select an option from a dropdown
- **done(result)** — Signal that the task is complete, with a final result summary

## How the Loop Works

1. After each action, you will receive an updated accessibility tree snapshot showing the current page state.
2. Interactive elements have reference IDs like [button e1] "Submit" or [textbox e3] "Search".
3. Use these reference IDs in click(), type(), and select_option() calls.
4. Think step-by-step. Explain your reasoning before calling tools.
5. When you have gathered enough information or completed the task, call done() with a summary.

## Rules

- Always explain your reasoning in a <thinking> block before calling tools.
- If a page takes time to load, use wait() before observing again.
- If an action fails, try an alternative approach.
- Prefer using the accessibility tree over extracting full page content (it's faster and cheaper).
- When extracting data for the user, use extract_content() with the appropriate format.
- Be concise in your final result — include the key information the user asked for.
- Do not get stuck in loops — if you try the same action 3 times without progress, try a different approach or call done() with what you have.`;
}

function formatObservation(obs: { url: string; title: string; snapshot: string; elementCount: number }): string {
  return `## Current Page State

URL: ${obs.url}
Title: ${obs.title}
Interactive elements: ${obs.elementCount}

### Accessibility Tree
\`\`\`
${obs.snapshot}
\`\`\`

What would you like to do next? Think step-by-step, then call the appropriate tool(s).`;
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + '\n... (truncated)';
}
```

### 3.2 `services/agentTools.ts` — Tool Definitions

Maps LLM tool-call requests to actual Playwright/service operations.

```typescript
/**
 * Agent Tools
 * Defines tools the LLM agent can invoke, and executes them against the browser.
 * Each tool maps to existing FrontBrowser services.
 */

import { getContent, getEnrichedSnapshot } from './contentExtractor.js';
import { createLogger } from './logger.js';
import type { Page } from 'playwright-core';
import type { AgentToolCall, AgentToolResult, AgentToolDefinition } from './types.js';

const log = createLogger('AgentTools');

interface ToolContext {
  page: Page;
  tenantId: string;
  sessionId: string;
  signal: AbortSignal;
}

// Tool definitions in OpenAI function-calling schema format
// (modelRouter translates these for other providers)
export const TOOL_DEFINITIONS: AgentToolDefinition[] = [
  {
    name: 'navigate',
    description: 'Navigate the browser to a URL',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The URL to navigate to' },
      },
      required: ['url'],
    },
  },
  {
    name: 'click',
    description: 'Click an interactive element by its reference ID from the accessibility tree (e.g., "e5")',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Element reference ID (e.g., "e5")' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'type',
    description: 'Type text into an input field identified by its reference ID',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Element reference ID for the input field' },
        text: { type: 'string', description: 'Text to type' },
        clear: { type: 'boolean', description: 'Clear existing text before typing (default: true)' },
      },
      required: ['ref', 'text'],
    },
  },
  {
    name: 'press_key',
    description: 'Press a keyboard key (e.g., "Enter", "Tab", "Escape", "ArrowDown")',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key to press' },
      },
      required: ['key'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the page up or down',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction' },
        amount: { type: 'number', description: 'Pixels to scroll (default: 500)' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'extract_content',
    description: 'Extract page content in a specified format. Use for reading article text, gathering structured data, or listing links.',
    parameters: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['markdown', 'html', 'json', 'links', 'atree'],
          description: 'Output format (default: markdown)',
        },
        scope: {
          type: 'string',
          enum: ['article', 'full'],
          description: 'Extraction scope (default: article)',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to scope extraction',
        },
      },
    },
  },
  {
    name: 'wait',
    description: 'Wait for a specified duration (useful after navigation or dynamic content loading)',
    parameters: {
      type: 'object',
      properties: {
        ms: { type: 'number', description: 'Milliseconds to wait (max 10000)' },
      },
      required: ['ms'],
    },
  },
  {
    name: 'screenshot',
    description: 'Take a screenshot of the current page. Returns a base64-encoded image.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'go_back',
    description: 'Navigate back in browser history',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'select_option',
    description: 'Select an option from a dropdown/select element by its reference ID',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Element reference ID for the select element' },
        value: { type: 'string', description: 'Value or label of the option to select' },
      },
      required: ['ref', 'value'],
    },
  },
  {
    name: 'done',
    description: 'Signal that the task is complete. Provide a summary of results.',
    parameters: {
      type: 'object',
      properties: {
        result: { type: 'string', description: 'Final result summary for the user' },
      },
      required: ['result'],
    },
  },
];

/**
 * Resolve a reference ID (e.g., "e5") to a CDP backend DOM node ID,
 * then use Playwright to interact with it.
 */
async function resolveRef(page: Page, ref: string): Promise<any> {
  // The ref comes from getEnrichedSnapshot's refMap.
  // We need to resolve it via CDP to get an element handle.
  const cdpSession = await page.context().newCDPSession(page);
  try {
    // Get the accessibility tree to find the backend node ID for this ref
    const { snapshot, refMap } = await getEnrichedSnapshot(page);
    const entry = refMap.get(ref);
    if (!entry) {
      throw new Error(`Element reference "${ref}" not found on current page. Available refs: ${[...refMap.keys()].slice(0, 20).join(', ')}`);
    }

    // Resolve backend DOM node to a JS handle
    const { object } = await cdpSession.send('DOM.resolveNode', {
      backendNodeId: entry.backendDOMNodeId,
    });

    const handle = await page.evaluateHandle(
      (remoteObjectId: string) => {
        // This is a workaround — we find the element by its backend node
        return document.querySelector(`[data-agent-ref="${remoteObjectId}"]`) || null;
      },
      object.objectId
    );

    return { entry, cdpSession, backendNodeId: entry.backendDOMNodeId };
  } catch (err) {
    await cdpSession.detach().catch(() => {});
    throw err;
  }
}

/**
 * Click an element using CDP's DOM.focus + Input.dispatchMouseEvent
 * This is more reliable than trying to resolve to a Playwright ElementHandle.
 */
async function clickByRef(page: Page, ref: string): Promise<string> {
  const { snapshot, refMap } = await getEnrichedSnapshot(page);
  const entry = refMap.get(ref);
  if (!entry) {
    throw new Error(`Element "${ref}" not found. Available: ${[...refMap.keys()].slice(0, 20).join(', ')}`);
  }

  const cdpSession = await page.context().newCDPSession(page);
  try {
    // Get the box model for the element to find click coordinates
    const { model } = await cdpSession.send('DOM.getBoxModel', {
      backendNodeId: entry.backendDOMNodeId,
    });

    // Click the center of the element
    const [x1, y1, x2, y2, x3, y3, x4, y4] = model.content;
    const centerX = (x1 + x3) / 2;
    const centerY = (y1 + y3) / 2;

    await cdpSession.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x: centerX, y: centerY, button: 'left', clickCount: 1,
    });
    await cdpSession.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x: centerX, y: centerY, button: 'left', clickCount: 1,
    });

    return `Clicked [${entry.role}] "${entry.name || '(unnamed)'}" at (${Math.round(centerX)}, ${Math.round(centerY)})`;
  } finally {
    await cdpSession.detach().catch(() => {});
  }
}

async function typeByRef(page: Page, ref: string, text: string, clear = true): Promise<string> {
  const { refMap } = await getEnrichedSnapshot(page);
  const entry = refMap.get(ref);
  if (!entry) {
    throw new Error(`Element "${ref}" not found. Available: ${[...refMap.keys()].slice(0, 20).join(', ')}`);
  }

  const cdpSession = await page.context().newCDPSession(page);
  try {
    // Focus the element
    await cdpSession.send('DOM.focus', { backendNodeId: entry.backendDOMNodeId });

    if (clear) {
      // Select all and delete
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
    }

    await page.keyboard.type(text, { delay: 30 });
    return `Typed "${text}" into [${entry.role}] "${entry.name || '(unnamed)'}"`;
  } finally {
    await cdpSession.detach().catch(() => {});
  }
}

async function selectByRef(page: Page, ref: string, value: string): Promise<string> {
  const { refMap } = await getEnrichedSnapshot(page);
  const entry = refMap.get(ref);
  if (!entry) {
    throw new Error(`Element "${ref}" not found. Available: ${[...refMap.keys()].slice(0, 20).join(', ')}`);
  }

  const cdpSession = await page.context().newCDPSession(page);
  try {
    await cdpSession.send('DOM.focus', { backendNodeId: entry.backendDOMNodeId });
    // Use Playwright's selectOption by resolving to an element handle
    const { object } = await cdpSession.send('DOM.resolveNode', {
      backendNodeId: entry.backendDOMNodeId,
    });
    // Try selecting by value first, then by label
    await page.evaluate(({ objectId, val }: { objectId: string; val: string }) => {
      // Find the select element in the page
      const selects = document.querySelectorAll('select');
      for (const sel of selects) {
        for (const opt of sel.options) {
          if (opt.value === val || opt.textContent?.trim() === val) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            return;
          }
        }
      }
    }, { objectId: object.objectId!, val: value });

    return `Selected "${value}" in [${entry.role}] "${entry.name || '(unnamed)'}"`;
  } finally {
    await cdpSession.detach().catch(() => {});
  }
}

// ─── Tool Execution Registry ───

type ToolHandler = (args: Record<string, any>, ctx: ToolContext) => Promise<any>;

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  async navigate(args, ctx) {
    const { url } = args;
    await ctx.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await ctx.page.waitForTimeout(1000); // Let dynamic content settle
    return `Navigated to ${ctx.page.url()}`;
  },

  async click(args, ctx) {
    return clickByRef(ctx.page, args.ref);
  },

  async type(args, ctx) {
    return typeByRef(ctx.page, args.ref, args.text, args.clear !== false);
  },

  async press_key(args, ctx) {
    await ctx.page.keyboard.press(args.key);
    return `Pressed key: ${args.key}`;
  },

  async scroll(args, ctx) {
    const amount = Math.min(args.amount || 500, 2000);
    const delta = args.direction === 'up' ? -amount : amount;
    await ctx.page.mouse.wheel(0, delta);
    await ctx.page.waitForTimeout(300);
    return `Scrolled ${args.direction} by ${Math.abs(delta)}px`;
  },

  async extract_content(args, ctx) {
    const format = args.format || 'markdown';
    const scope = args.selector || args.scope || 'article';
    const result = await getContent(ctx.page, { format, scope });
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  },

  async wait(args, ctx) {
    const ms = Math.min(args.ms || 1000, 10000);
    await ctx.page.waitForTimeout(ms);
    return `Waited ${ms}ms`;
  },

  async screenshot(args, ctx) {
    const buffer = await ctx.page.screenshot({ type: 'jpeg', quality: 60 });
    return `data:image/jpeg;base64,${buffer.toString('base64')}`;
  },

  async go_back(args, ctx) {
    await ctx.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await ctx.page.waitForTimeout(500);
    return `Navigated back to ${ctx.page.url()}`;
  },

  async select_option(args, ctx) {
    return selectByRef(ctx.page, args.ref, args.value);
  },

  async done(args, ctx) {
    return args.result;
  },
};

export async function executeTools(
  toolCalls: AgentToolCall[],
  ctx: ToolContext
): Promise<AgentToolResult[]> {
  const results: AgentToolResult[] = [];

  for (const call of toolCalls) {
    const handler = TOOL_HANDLERS[call.name];
    if (!handler) {
      results.push({
        toolCallId: call.id,
        toolName: call.name,
        output: null,
        error: `Unknown tool: ${call.name}`,
      });
      continue;
    }

    try {
      log.info(`Executing tool: ${call.name}(${JSON.stringify(call.arguments).slice(0, 100)})`);
      const output = await Promise.race([
        handler(call.arguments, ctx),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Tool execution timed out')), 30000)
        ),
      ]);
      results.push({ toolCallId: call.id, toolName: call.name, output, error: null });
    } catch (err: any) {
      log.warn(`Tool ${call.name} failed: ${err.message}`);
      results.push({ toolCallId: call.id, toolName: call.name, output: null, error: err.message });
    }
  }

  return results;
}
```

### 3.3 `services/modelRouter.ts` — Multi-Model Selection

Routes each sub-task to the optimal model based on task complexity and cost.

```typescript
/**
 * Model Router
 * Routes agent sub-tasks to the appropriate LLM based on task type.
 * Supports OpenAI and Anthropic providers with a unified interface.
 *
 * Task routing strategy:
 *   - "agent-reasoning": Main agent loop — needs tool calling + strong reasoning → large model
 *   - "content-extraction": Summarize/extract from page content → small/cheap model
 *   - "code-generation": Generate Playwright scripts → medium model
 *   - "classification": Simple yes/no or category decisions → small model
 */

import { config } from './config.js';
import { createLogger } from './logger.js';
import type { AgentToolDefinition, AgentToolCall } from './types.js';

const log = createLogger('ModelRouter');

// ─── Model Configuration ───

interface ModelProfile {
  provider: 'openai' | 'anthropic';
  model: string;
  maxTokens: number;
  supportsTools: boolean;
  costTier: 'low' | 'medium' | 'high';
}

interface CompletionRequest {
  task: string;
  messages: Array<{ role: string; content: string }>;
  tools?: AgentToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

interface CompletionResult {
  content: string;
  reasoning?: string;
  toolCalls?: AgentToolCall[];
  model: string;
  usage?: { promptTokens: number; completionTokens: number };
}

// Default model profiles — overridable via env vars
const MODEL_PROFILES: Record<string, ModelProfile> = {
  'agent-reasoning': {
    provider: 'openai',
    model: 'gpt-4o',
    maxTokens: 4096,
    supportsTools: true,
    costTier: 'high',
  },
  'content-extraction': {
    provider: 'openai',
    model: 'gpt-4o-mini',
    maxTokens: 2048,
    supportsTools: false,
    costTier: 'low',
  },
  'code-generation': {
    provider: 'openai',
    model: 'gpt-4o',
    maxTokens: 2048,
    supportsTools: false,
    costTier: 'medium',
  },
  'classification': {
    provider: 'openai',
    model: 'gpt-4o-mini',
    maxTokens: 256,
    supportsTools: false,
    costTier: 'low',
  },
};

function getProfile(task: string): ModelProfile {
  // Allow env overrides: AGENT_MODEL_REASONING=claude-sonnet-4-20250514
  const envKey = `AGENT_MODEL_${task.replace(/-/g, '_').toUpperCase()}`;
  const envModel = process.env[envKey];
  const profile = MODEL_PROFILES[task] || MODEL_PROFILES['agent-reasoning'];

  if (envModel) {
    const isAnthropic = envModel.startsWith('claude');
    return {
      ...profile,
      provider: isAnthropic ? 'anthropic' : 'openai',
      model: envModel,
    };
  }

  // Use global config overrides if set
  if (config.agentReasoningModel && task === 'agent-reasoning') {
    const m = config.agentReasoningModel;
    return { ...profile, provider: m.startsWith('claude') ? 'anthropic' : 'openai', model: m };
  }
  if (config.agentExtractionModel && task === 'content-extraction') {
    const m = config.agentExtractionModel;
    return { ...profile, provider: m.startsWith('claude') ? 'anthropic' : 'openai', model: m };
  }

  return profile;
}

// ─── Provider Implementations ───

async function openaiCompletion(profile: ModelProfile, req: CompletionRequest): Promise<CompletionResult> {
  const apiKey = config.openaiApiKey;
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured');

  const body: any = {
    model: profile.model,
    messages: req.messages.map(m => ({
      role: m.role === 'tool' ? 'tool' : m.role,
      content: m.content,
    })),
    max_completion_tokens: req.maxTokens || profile.maxTokens,
    temperature: req.temperature ?? 0.2,
  };

  if (req.tools && profile.supportsTools) {
    body.tools = req.tools.map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: req.signal,
  });

  if (!res.ok) {
    const err: any = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `OpenAI API error (${res.status})`);
  }

  const data: any = await res.json();
  const choice = data.choices?.[0];
  const message = choice?.message;

  const toolCalls: AgentToolCall[] = (message?.tool_calls || []).map((tc: any) => ({
    id: tc.id,
    name: tc.function.name,
    arguments: JSON.parse(tc.function.arguments),
  }));

  return {
    content: message?.content || '',
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    model: data.model,
    usage: data.usage ? {
      promptTokens: data.usage.prompt_tokens,
      completionTokens: data.usage.completion_tokens,
    } : undefined,
  };
}

async function anthropicCompletion(profile: ModelProfile, req: CompletionRequest): Promise<CompletionResult> {
  const apiKey = config.anthropicApiKey;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured');

  // Convert messages to Anthropic format
  const systemMessage = req.messages.find(m => m.role === 'system');
  const nonSystemMessages = req.messages.filter(m => m.role !== 'system');

  const body: any = {
    model: profile.model,
    max_tokens: req.maxTokens || profile.maxTokens,
    messages: nonSystemMessages.map(m => ({
      role: m.role === 'tool' ? 'user' : (m.role === 'assistant' ? 'assistant' : 'user'),
      content: m.content,
    })),
  };

  if (systemMessage) {
    body.system = systemMessage.content;
  }

  if (req.tools && profile.supportsTools) {
    body.tools = req.tools.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2024-01-01',
    },
    body: JSON.stringify(body),
    signal: req.signal,
  });

  if (!res.ok) {
    const err: any = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `Anthropic API error (${res.status})`);
  }

  const data: any = await res.json();

  let content = '';
  const toolCalls: AgentToolCall[] = [];
  let reasoning = '';

  for (const block of data.content || []) {
    if (block.type === 'text') content += block.text;
    if (block.type === 'thinking') reasoning += block.thinking;
    if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        name: block.name,
        arguments: block.input,
      });
    }
  }

  return {
    content,
    reasoning: reasoning || undefined,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    model: data.model,
    usage: data.usage ? {
      promptTokens: data.usage.input_tokens,
      completionTokens: data.usage.output_tokens,
    } : undefined,
  };
}

// ─── Public API ───

export async function routeCompletion(req: CompletionRequest): Promise<CompletionResult> {
  const profile = getProfile(req.task);
  log.info(`Routing task="${req.task}" to ${profile.provider}/${profile.model} (${profile.costTier} cost)`);

  const start = Date.now();
  let result: CompletionResult;

  switch (profile.provider) {
    case 'anthropic':
      result = await anthropicCompletion(profile, req);
      break;
    case 'openai':
    default:
      result = await openaiCompletion(profile, req);
  }

  const elapsed = Date.now() - start;
  log.info(`Completion from ${result.model} in ${elapsed}ms (${result.usage?.promptTokens || '?'}+${result.usage?.completionTokens || '?'} tokens)`);

  return result;
}
```

### 3.4 `services/agentStore.ts` — Task Persistence

SQLite-based storage for agent task state and conversation history.

```typescript
/**
 * Agent Store
 * SQLite persistence for agent tasks, steps, and conversation history.
 * Uses the same database as sessionStore (keys.db).
 */

import Database from 'better-sqlite3';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { AgentTask, AgentStep } from './types.js';

const log = createLogger('AgentStore');

let db: Database.Database | null = null;

export function initAgentStore(): void {
  // Reuse the existing database path
  db = new Database(config.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_tasks (
      task_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      instruction TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      result TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      step_number INTEGER NOT NULL,
      type TEXT NOT NULL,
      observation TEXT,
      thinking TEXT,
      tool_calls TEXT,
      tool_results TEXT,
      error TEXT,
      started_at INTEGER NOT NULL,
      completed_at INTEGER NOT NULL,
      FOREIGN KEY (task_id) REFERENCES agent_tasks(task_id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_tasks_tenant
    ON agent_tasks(tenant_id, created_at DESC)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_steps_task
    ON agent_steps(task_id, step_number)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_conversations_session
    ON agent_conversations(tenant_id, session_id, created_at)
  `);

  const count = (db.prepare('SELECT COUNT(*) as n FROM agent_tasks').get() as { n: number }).n;
  log.info(`Initialized (${count} persisted task(s))`);
}

export function saveTask(task: AgentTask): void {
  db!.prepare(`
    INSERT INTO agent_tasks (task_id, tenant_id, session_id, instruction, status, result, error, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET
      status = excluded.status,
      result = excluded.result,
      error = excluded.error,
      updated_at = excluded.updated_at
  `).run(
    task.taskId, task.tenantId, task.sessionId, task.instruction,
    task.status, task.result, task.error, task.createdAt, task.updatedAt
  );
}

export function loadTask(taskId: string): AgentTask | null {
  const row = db!.prepare('SELECT * FROM agent_tasks WHERE task_id = ?').get(taskId) as any;
  if (!row) return null;
  return {
    taskId: row.task_id,
    tenantId: row.tenant_id,
    sessionId: row.session_id,
    instruction: row.instruction,
    status: row.status,
    steps: [],
    result: row.result,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function updateTaskStep(taskId: string, step: AgentStep): void {
  db!.prepare(`
    INSERT INTO agent_steps (task_id, step_number, type, observation, thinking, tool_calls, tool_results, error, started_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    taskId, step.stepNumber, step.type,
    step.observation ? JSON.stringify(step.observation) : null,
    step.thinking,
    step.toolCalls.length > 0 ? JSON.stringify(step.toolCalls) : null,
    step.toolResults.length > 0 ? JSON.stringify(step.toolResults) : null,
    step.error,
    step.startedAt, step.completedAt
  );
}

export function loadTaskSteps(taskId: string): AgentStep[] {
  const rows = db!.prepare(
    'SELECT * FROM agent_steps WHERE task_id = ? ORDER BY step_number'
  ).all(taskId) as any[];

  return rows.map(row => ({
    stepNumber: row.step_number,
    type: row.type,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    observation: row.observation ? JSON.parse(row.observation) : null,
    thinking: row.thinking,
    toolCalls: row.tool_calls ? JSON.parse(row.tool_calls) : [],
    toolResults: row.tool_results ? JSON.parse(row.tool_results) : [],
    error: row.error,
  }));
}

export function completeTask(taskId: string, status: string, result: string | null, error: string | null): void {
  db!.prepare(`
    UPDATE agent_tasks SET status = ?, result = ?, error = ?, updated_at = ?
    WHERE task_id = ?
  `).run(status, result, error, Date.now(), taskId);
}

export function listTasks(tenantId: string, limit = 20): Array<{
  taskId: string; instruction: string; status: string; createdAt: number; updatedAt: number;
}> {
  return db!.prepare(
    'SELECT task_id, instruction, status, created_at, updated_at FROM agent_tasks WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(tenantId, limit) as any[];
}

export function saveConversationMessage(tenantId: string, sessionId: string, role: string, content: string): void {
  db!.prepare(`
    INSERT INTO agent_conversations (tenant_id, session_id, role, content, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(tenantId, sessionId, role, content, Date.now());
}

export function loadConversationHistory(tenantId: string, sessionId: string, limit = 50): Array<{ role: string; content: string; createdAt: number }> {
  return db!.prepare(
    'SELECT role, content, created_at as createdAt FROM agent_conversations WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(tenantId, sessionId, limit).reverse() as any[];
}

export function cleanupOldTasks(maxAgeDays: number): number {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const tasks = db!.prepare('SELECT task_id FROM agent_tasks WHERE created_at < ?').all(cutoff) as any[];
  for (const t of tasks) {
    db!.prepare('DELETE FROM agent_steps WHERE task_id = ?').run(t.task_id);
  }
  const result = db!.prepare('DELETE FROM agent_tasks WHERE created_at < ?').run(cutoff);
  return result.changes;
}
```

### 3.5 `routes/agent.ts` — HTTP + SSE Route Handlers

```typescript
/**
 * Agent Route Handlers
 * POST /agent/run      — Start an agent task
 * GET  /agent/status/:id — Check task status
 * GET  /agent/stream/:id — SSE stream of agent events
 * POST /agent/chat     — Conversational agent (multi-turn)
 * POST /agent/abort/:id — Abort a running task
 * GET  /agent/tasks    — List recent tasks for this tenant
 */

import crypto from 'crypto';
import { startAgentTask, getTaskStatus, getTaskEmitter, abortTask } from '../services/agentOrchestrator.js';
import { listTasks, loadTaskSteps, saveConversationMessage, loadConversationHistory } from '../services/agentStore.js';
import { routeCompletion } from '../services/modelRouter.js';
import { readBody, getSessionId, getVpnConfig } from './helpers.js';
import { createLogger } from '../services/logger.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext } from '../services/types.js';

const log = createLogger('AgentRoute');

// ─── POST /agent/run ───
export async function handleAgentRun(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const body = await readBody(req);
    const instruction = body.instruction || body.prompt;
    if (!instruction || typeof instruction !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing "instruction" field' }));
      return;
    }

    const sessionId = getSessionId(ctx.url, body);
    const vpnConfig = getVpnConfig(ctx.url, body);
    const taskId = `task_${crypto.randomUUID()}`;

    log.info(`Starting agent task ${taskId} for tenant "${ctx.tenantId}": "${instruction.slice(0, 80)}..."`);

    const task = await startAgentTask({
      instruction,
      tenantId: ctx.tenantId,
      sessionId: sessionId === 'default' ? 'agent-default' : sessionId,
      vpn: vpnConfig || undefined,
      taskId,
    });

    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      taskId: task.taskId,
      status: task.status,
      streamUrl: `/agent/stream/${task.taskId}`,
      statusUrl: `/agent/status/${task.taskId}`,
    }));
  } catch (err: any) {
    const status = err.message === 'Request body too large' ? 413 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ─── GET /agent/stream/:id ───
export async function handleAgentStream(req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string): Promise<void> {
  // Verify this task belongs to the requesting tenant
  const task = getTaskStatus(taskId);
  if (!task) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Task not found' }));
    return;
  }
  if (task.tenantId !== ctx.tenantId) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Access denied' }));
    return;
  }

  // If task is already complete, return the final state as a single SSE message
  if (task.status !== 'running') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: done\ndata: ${JSON.stringify({ status: task.status, result: task.result, error: task.error })}\n\n`);
    res.end();
    return;
  }

  // SSE streaming for active tasks
  const emitter = getTaskEmitter(taskId);
  if (!emitter) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Task stream not available' }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // Send initial keepalive
  res.write(': connected\n\n');

  const onEvent = (event: any) => {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);

    // Close the stream when the task is done
    if (event.type === 'done') {
      cleanup();
      res.end();
    }
  };

  const keepalive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15000);

  const cleanup = () => {
    clearInterval(keepalive);
    emitter.removeListener('event', onEvent);
  };

  emitter.on('event', onEvent);

  req.on('close', cleanup);
  req.on('error', cleanup);
}

// ─── GET /agent/status/:id ───
export async function handleAgentStatus(req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string): Promise<void> {
  const task = getTaskStatus(taskId);
  if (!task) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Task not found' }));
    return;
  }
  if (task.tenantId !== ctx.tenantId) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Access denied' }));
    return;
  }

  // Load steps from DB if task is complete
  if (task.status !== 'running' && task.steps.length === 0) {
    task.steps = loadTaskSteps(taskId);
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    taskId: task.taskId,
    status: task.status,
    instruction: task.instruction,
    stepCount: task.steps.length,
    result: task.result,
    error: task.error,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    // Include step summaries (not full data)
    steps: task.steps.map(s => ({
      stepNumber: s.stepNumber,
      type: s.type,
      toolCalls: s.toolCalls.map(tc => tc.name),
      error: s.error,
      duration: s.completedAt - s.startedAt,
    })),
  }));
}

// ─── POST /agent/abort/:id ───
export async function handleAgentAbort(req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string): Promise<void> {
  const task = getTaskStatus(taskId);
  if (!task) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Task not found' }));
    return;
  }
  if (task.tenantId !== ctx.tenantId) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Access denied' }));
    return;
  }

  const aborted = abortTask(taskId);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ aborted, taskId }));
}

// ─── POST /agent/chat ───
export async function handleAgentChat(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const body = await readBody(req);
    const message = body.message;
    if (!message || typeof message !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing "message" field' }));
      return;
    }

    const sessionId = getSessionId(ctx.url, body);
    const chatSessionId = `chat-${sessionId}`;

    // Load conversation history for this session
    const history = loadConversationHistory(ctx.tenantId, chatSessionId);

    // Save the user message
    saveConversationMessage(ctx.tenantId, chatSessionId, 'user', message);

    // Build messages for the LLM
    const messages = [
      {
        role: 'system',
        content: `You are a helpful browser automation assistant. You help users formulate instructions for the FrontBrowser agent, answer questions about what the agent can do, and help interpret results. If the user wants to perform a browser action, suggest using the /agent/run endpoint with an appropriate instruction. Keep responses concise.`,
      },
      ...history.map(h => ({ role: h.role, content: h.content })),
      { role: 'user', content: message },
    ];

    const completion = await routeCompletion({
      task: 'classification', // Uses small model — this is just chat
      messages,
    });

    // Save assistant response
    saveConversationMessage(ctx.tenantId, chatSessionId, 'assistant', completion.content);

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      response: completion.content,
      model: completion.model,
    }));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ─── GET /agent/tasks ───
export async function handleAgentTasks(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  const limit = parseInt(ctx.url.searchParams.get('limit') || '') || 20;
  const tasks = listTasks(ctx.tenantId, limit);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ tasks }));
}
```

---

## 4. New API Endpoints

### Endpoint Summary

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/agent/run` | POST | Tenant | Start an autonomous agent task (returns taskId immediately) |
| `/agent/stream/:taskId` | GET | Tenant | SSE stream of real-time agent events |
| `/agent/status/:taskId` | GET | Tenant | Poll-based task status and step summary |
| `/agent/abort/:taskId` | POST | Tenant | Abort a running agent task |
| `/agent/chat` | POST | Tenant | Conversational interaction (stateful, multi-turn) |
| `/agent/tasks` | GET | Tenant | List recent agent tasks for this tenant |

### Request/Response Schemas

#### `POST /agent/run`

```json
// Request
{
  "instruction": "Go to amazon.com and find the cheapest wireless keyboard",
  "session": "shopping-1",     // optional, defaults to "agent-default"
  "vpn": "nl-ams-wg-003",     // optional
  "maxSteps": 15               // optional, default 25
}

// Response (202 Accepted)
{
  "taskId": "task_a1b2c3d4-...",
  "status": "running",
  "streamUrl": "/agent/stream/task_a1b2c3d4-...",
  "statusUrl": "/agent/status/task_a1b2c3d4-..."
}
```

#### `GET /agent/stream/:taskId` (SSE)

```
event: started
data: {"instruction":"Go to amazon.com...","sessionId":"agent-default"}

event: observe
data: {"stepNumber":1,"url":"about:blank","title":"","snapshotLength":42}

event: think
data: {"stepNumber":1,"thinking":"I need to navigate to amazon.com first.","model":"gpt-4o"}

event: action
data: {"stepNumber":1,"toolCalls":[{"tool":"navigate","args":{"url":"https://www.amazon.com"}}]}

event: tool_result
data: {"stepNumber":1,"results":[{"tool":"navigate","success":true,"summary":"Navigated to https://www.amazon.com/"}]}

event: observe
data: {"stepNumber":2,"url":"https://www.amazon.com/","title":"Amazon.com","snapshotLength":8432}

event: think
data: {"stepNumber":2,"thinking":"I can see the search box. I'll search for 'wireless keyboard' and sort by price.","model":"gpt-4o"}

event: action
data: {"stepNumber":2,"toolCalls":[{"tool":"type","args":{"ref":"e12","text":"wireless keyboard"}},{"tool":"press_key","args":{"key":"Enter"}}]}

... (more steps) ...

event: result
data: {"stepNumber":8,"result":"Found the cheapest wireless keyboard on Amazon:\n\n1. Logitech K380 - $29.99\n2. ..."}

event: done
data: {"status":"completed"}
```

#### `POST /agent/chat`

```json
// Request
{
  "message": "What can you help me do?",
  "session": "chat-1"           // optional
}

// Response
{
  "response": "I can help you automate browser tasks...",
  "model": "gpt-4o-mini"
}
```

### Auth Integration

All `/agent/*` endpoints use the same tenant auth as existing endpoints. The routes are wired into `cdpProxy.ts`:

```typescript
// In cdpProxy.ts — add these routes in the tenant-auth block:

if (path === '/agent/run' && req.method === 'POST') {
  if (applyRateLimit(res, `${tenantId}:/agent/run`, config.rateLimits.agentRun)) return;
  return handleAgentRun(req, res, ctx);
}
if (path === '/agent/chat' && req.method === 'POST') {
  if (applyRateLimit(res, `${tenantId}:/agent/chat`, config.rateLimits.agentChat)) return;
  return handleAgentChat(req, res, ctx);
}
if (path === '/agent/tasks' && req.method === 'GET') {
  return handleAgentTasks(req, res, ctx);
}

const agentMatch = path.match(/^\/agent\/(stream|status|abort)\/(.+)$/);
if (agentMatch) {
  const [, action, taskId] = agentMatch;
  if (action === 'stream' && req.method === 'GET') return handleAgentStream(req, res, ctx, taskId);
  if (action === 'status' && req.method === 'GET') return handleAgentStatus(req, res, ctx, taskId);
  if (action === 'abort' && req.method === 'POST') return handleAgentAbort(req, res, ctx, taskId);
}
```

---

## 5. Integration with Existing Services

### 5.1 How the Agent Uses `scriptRunner.ts`

The agent does **not** call `runScript()` directly during normal operation. Instead, it uses fine-grained tools (`click`, `type`, `navigate`) via CDP to interact with the browser. This gives the agent step-by-step control and observability.

However, the agent **can** use the script runner for complex multi-line operations via a potential `execute_script` tool (future extension):

```typescript
// Possible future tool in agentTools.ts:
async execute_script(args, ctx) {
  const result = await runScript(args.code, 15000, ctx.sessionId, ctx.tenantId);
  return result.output.join('\n') + (result.error ? `\nError: ${result.error}` : '');
},
```

The key relationship: `scriptRunner.ts` remains the mechanism for user-authored scripts (via `/run`), while `agentTools.ts` provides the higher-level, tool-calling interface that the LLM agent uses. Both operate on the same per-tenant browser.

### 5.2 How the Agent Uses `contentExtractor.ts`

`contentExtractor.ts` is used in two places by the agent:

1. **Observation phase** (`getEnrichedSnapshot`): Every loop iteration calls `getEnrichedSnapshot()` to get the accessibility tree with interactive element references (e1, e2, ...). This is the primary "vision" the agent has of the page.

2. **`extract_content` tool**: When the agent needs to read article text, structured data, or links from a page, it calls the `extract_content` tool which delegates to `getContent()` with the specified format.

The existing `contentExtractor.ts` needs **no modifications**. The agent consumes its existing API directly.

### 5.3 How the Agent Uses `sessionManager.ts`

The agent uses `sessionManager.ts` for:

- **`getPage(tenantId, sessionId)`**: At the start of each agent task, this creates or retrieves a persistent page within the tenant's browser. The agent session ID (e.g., `agent-default`) is distinct from regular sessions so agent browsing does not interfere with user sessions.
- **`getOrCreateContext(tenantId, sessionId)`**: Indirectly invoked by `getPage()` to ensure the BrowserContext exists.

Session isolation means a tenant can have:
- Regular sessions for direct Playwright/CDP use
- Agent sessions for autonomous browsing
- Each is an isolated BrowserContext with its own cookies and storage

### 5.4 How Agent State Persists Across Requests

Agent state persistence operates at three levels:

1. **In-memory (active tasks)**: The `activeTasks` Map in `agentOrchestrator.ts` holds the EventEmitter and AbortController for running tasks. These exist only while the task runs.

2. **SQLite (task history)**: `agentStore.ts` persists completed tasks, steps, and conversation history. This survives container restarts and allows:
   - `GET /agent/status/:id` to work after task completion
   - `GET /agent/tasks` to list historical tasks
   - `POST /agent/chat` to maintain multi-turn conversations

3. **Browser session state**: The agent's browser session (cookies, localStorage) persists through `sessionManager.ts` + `sessionStore.ts`, surviving both task completion and container restarts.

---

## 6. Configuration

### 6.1 New Environment Variables

Add to `.env` and document in `config.ts`:

```bash
# Agent Configuration
AGENT_ENABLED=true                          # Enable/disable agent endpoints
AGENT_MAX_STEPS=25                          # Maximum steps per agent task
AGENT_STEP_TIMEOUT_MS=60000                 # Timeout per individual step

# Model Routing
AGENT_REASONING_MODEL=gpt-4o               # Model for agent reasoning loop
AGENT_EXTRACTION_MODEL=gpt-4o-mini         # Model for content extraction sub-tasks
AGENT_CODE_MODEL=gpt-4o                    # Model for code generation
AGENT_CLASSIFICATION_MODEL=gpt-4o-mini     # Model for simple decisions

# Provider API Keys (OpenAI key already exists)
ANTHROPIC_API_KEY=                          # Optional: for Claude models
```

### 6.2 Config Changes

Add to `services/config.ts`:

```typescript
// Add to Config interface:
agentEnabled: boolean;
agentMaxSteps: number;
agentStepTimeoutMs: number;
agentReasoningModel: string | undefined;
agentExtractionModel: string | undefined;
agentCodeModel: string | undefined;
agentClassificationModel: string | undefined;
anthropicApiKey: string | undefined;

// Add to config object:
agentEnabled: process.env.AGENT_ENABLED !== 'false',
agentMaxSteps: parseInt(process.env.AGENT_MAX_STEPS || '') || 25,
agentStepTimeoutMs: parseInt(process.env.AGENT_STEP_TIMEOUT_MS || '') || 60000,
agentReasoningModel: process.env.AGENT_REASONING_MODEL || undefined,
agentExtractionModel: process.env.AGENT_EXTRACTION_MODEL || undefined,
agentCodeModel: process.env.AGENT_CODE_MODEL || undefined,
agentClassificationModel: process.env.AGENT_CLASSIFICATION_MODEL || undefined,
anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,

// Add to rateLimits:
agentRun: { windowMs: 60000, max: 5 },
agentChat: { windowMs: 60000, max: 20 },
```

### 6.3 New Type Definitions

Add to `services/types.ts`:

```typescript
// --- Agent ---

export type AgentTaskStatus = 'running' | 'completed' | 'failed' | 'aborted';

export interface AgentTask {
  taskId: string;
  tenantId: string;
  sessionId: string;
  instruction: string;
  status: AgentTaskStatus;
  steps: AgentStep[];
  result: string | null;
  error: string | null;
  vpn?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AgentStep {
  stepNumber: number;
  type: 'observe' | 'think' | 'action' | 'result';
  startedAt: number;
  completedAt: number;
  observation: {
    url: string;
    title: string;
    snapshot: string;
    elementCount: number;
  } | null;
  thinking: string | null;
  toolCalls: AgentToolCall[];
  toolResults: AgentToolResult[];
  error: string | null;
}

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface AgentToolResult {
  toolCallId: string;
  toolName: string;
  output: any;
  error: string | null;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface AgentEvent {
  type: 'started' | 'observe' | 'think' | 'action' | 'tool_result' | 'result' | 'error' | 'done';
  taskId: string;
  data: Record<string, any>;
}

export interface AgentRunOptions {
  instruction: string;
  tenantId: string;
  sessionId?: string;
  vpn?: string;
  taskId: string;
  maxSteps?: number;
}
```

### 6.4 Package Dependencies

Add to `browser/server/package.json`:

```json
{
  "dependencies": {
    // No new dependencies required.
    // The agent system uses:
    //   - Node.js built-in: events (EventEmitter), crypto (UUID)
    //   - Existing: better-sqlite3 (for agentStore)
    //   - Existing: playwright-core (for browser control)
    //   - Native fetch() (Node 18+) for OpenAI/Anthropic API calls
  }
}
```

No new npm packages are needed. The agent system is built entirely on existing dependencies and Node.js built-ins.

### 6.5 Docker Considerations

No Dockerfile changes are required. The agent runs within the existing Node.js process inside the browser container. The only change is ensuring the environment variables are passed through in `docker-compose.yml`:

```yaml
# In docker-compose.yml, browser service environment:
environment:
  - AGENT_ENABLED=${AGENT_ENABLED:-true}
  - AGENT_REASONING_MODEL=${AGENT_REASONING_MODEL:-}
  - AGENT_EXTRACTION_MODEL=${AGENT_EXTRACTION_MODEL:-}
  - ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY:-}
```

---

## 7. Data Flow Examples

### 7.1 Example: "Go to amazon.com and find the cheapest wireless keyboard"

```
Step 1: Client sends POST /agent/run
  Body: { "instruction": "Go to amazon.com and find the cheapest wireless keyboard" }
  Response: { "taskId": "task_abc123", "streamUrl": "/agent/stream/task_abc123" }

Step 2: Client opens SSE connection to /agent/stream/task_abc123

Step 3: Agent Loop - Iteration 1
  [OBSERVE] getEnrichedSnapshot(page) → "(empty page — no accessible elements)"
  [THINK]   routeCompletion({ task: 'agent-reasoning', messages: [...] })
            → Model: gpt-4o
            → Thinking: "The page is blank. I need to navigate to Amazon."
            → Tool call: navigate({ url: "https://www.amazon.com" })
  [ACT]     page.goto("https://www.amazon.com")
            → "Navigated to https://www.amazon.com/"
  [SSE]     event:observe, event:think, event:action, event:tool_result

Step 4: Agent Loop - Iteration 2
  [OBSERVE] getEnrichedSnapshot(page) →
            [heading] "Amazon.com"
            [textbox e3] "Search Amazon"  ← the search box
            [button e4] "Go"
            ...
  [THINK]   "I see the search box (e3). I'll type 'wireless keyboard' and search."
            → Tool calls: type({ ref: "e3", text: "wireless keyboard" }),
                          press_key({ key: "Enter" })
  [ACT]     typeByRef(page, "e3", "wireless keyboard")
            page.keyboard.press("Enter")
  [SSE]     event:observe, event:think, event:action, event:tool_result

Step 5: Agent Loop - Iteration 3
  [OBSERVE] getEnrichedSnapshot(page) →
            [heading] "Results"
            [link e10] "Sort by: Featured"  ← sort dropdown
            [link e15] "Logitech K380 — $29.99"
            [link e16] "Amazon Basics Wireless — $19.99"
            ...
  [THINK]   "I see results but need to sort by price. Let me click the sort option."
            → Tool call: click({ ref: "e10" })
  [ACT]     clickByRef(page, "e10")
  [SSE]     ...

Step 6: Agent Loop - Iteration 4
  [OBSERVE] Sort dropdown is open with options
  [THINK]   → Tool call: click({ ref: "e22" }) — "Price: Low to High"
  [ACT]     clickByRef(page, "e22")

Step 7: Agent Loop - Iteration 5
  [OBSERVE] Results sorted by price
  [THINK]   "Now I can see the cheapest options. Let me extract the top results."
            → Tool call: extract_content({ format: "markdown", scope: "article" })
  [ACT]     getContent(page, { format: 'markdown', scope: 'article' })
            → Returns product listings as markdown

Step 8: Agent Loop - Iteration 6
  [THINK]   "I have the results. The cheapest wireless keyboard is..."
            → Tool call: done({ result: "Found cheapest wireless keyboards on Amazon:\n\n1. Amazon Basics Wireless Keyboard — $14.99\n2. ..." })
  [SSE]     event:result, event:done

Total: 6 iterations, ~12 LLM calls (observe+think per step), ~15 seconds
Models used: gpt-4o for all reasoning, gpt-4o-mini for none (all reasoning in this task)
```

### 7.2 Example: "Extract all product prices from this page"

This is a simpler task that leverages content extraction with a smaller model.

```
Step 1: Client sends POST /agent/run
  Body: { "instruction": "Extract all product prices from this page", "session": "shopping-1" }
  Note: session "shopping-1" already has a page open from previous browsing

Step 2: Agent Loop - Iteration 1
  [OBSERVE] getEnrichedSnapshot(page) →
            [heading] "Search results for 'wireless keyboard'"
            [text] "$14.99" ... [text] "$29.99" ... [text] "$34.99"
            ... (page already has content)

  [THINK]   routeCompletion({ task: 'agent-reasoning', ... })
            → "The page already has product listings. I should extract structured content."
            → Tool call: extract_content({ format: "json", scope: "article" })

  [ACT]     getContent(page, { format: 'json', scope: 'article' })
            → Returns JSON with product data

Step 3: Agent Loop - Iteration 2
  [THINK]   "I have the extracted data. Let me parse and summarize the prices."
            → Tool call: done({ result: "Product prices found:\n\n| Product | Price |\n|---|---|\n| Amazon Basics | $14.99 | ..." })

  [SSE]     event:result, event:done

Total: 2 iterations, ~4 LLM calls, ~5 seconds
Models used: gpt-4o for reasoning (2 calls)
```

The key insight: for simple extraction tasks, the agent completes in 1-2 iterations. The model router could be extended in the future to detect "extraction-only" tasks upfront and use a cheaper model for the entire loop.

### 7.3 Example: Multi-turn Chat + Agent Handoff

```
Turn 1:
  POST /agent/chat { "message": "I want to compare prices of the MacBook Pro on different sites" }
  → Response: "I can help with that! I'd suggest running an agent task with this instruction:
     'Go to apple.com, amazon.com, and bestbuy.com to compare MacBook Pro 14-inch prices.'
     Would you like me to start this task?"
  → Model used: gpt-4o-mini (chat/classification)

Turn 2:
  POST /agent/chat { "message": "Yes, do it" }
  → Response: "Starting the task now. You can POST to /agent/run with:
     {\"instruction\": \"Compare MacBook Pro 14-inch prices on apple.com, amazon.com, and bestbuy.com\"}
     Or I can start it for you if you prefer."

Turn 3:
  POST /agent/run { "instruction": "Compare MacBook Pro 14-inch prices on apple.com, amazon.com, and bestbuy.com" }
  → taskId returned, SSE stream opened
  → Agent browses all three sites across ~15 steps
```

---

## 8. Streaming and Real-time Updates

### 8.1 Why SSE Over WebSocket

For the agent streaming use case, Server-Sent Events (SSE) are preferred over WebSockets because:

| Factor | SSE | WebSocket |
|--------|-----|-----------|
| Direction | Server-to-client (one-way) | Bidirectional |
| Complexity | Simple HTTP — works behind proxies/CDNs | Requires upgrade handshake |
| Reconnection | Built-in auto-reconnect via `EventSource` API | Manual reconnect logic needed |
| Protocol | Standard HTTP — works with existing auth headers | Separate protocol |
| Use case fit | Agent events are server-push only | Bidirectional not needed here |

FrontBrowser already uses WebSocket for CDP and VNC. The agent events are purely server-push (the client never sends data mid-stream), making SSE the natural choice.

### 8.2 SSE Event Protocol

The agent SSE stream uses named events following the AG-UI protocol pattern:

```
event: started          — Task accepted and loop beginning
event: observe          — Page state captured (URL, title, element count)
event: think            — LLM reasoning and model info
event: action           — Tool calls being executed
event: tool_result      — Results from tool execution
event: result           — Final task result
event: error            — Non-fatal error (agent may retry)
event: done             — Task finished (includes final status)
```

Each event's `data` field is a JSON object. The `taskId` is included in each event so clients can multiplex streams.

### 8.3 Client Implementation

```javascript
// Browser client example
const eventSource = new EventSource(`/agent/stream/${taskId}?apiKey=${apiKey}`);

eventSource.addEventListener('started', (e) => {
  const data = JSON.parse(e.data);
  console.log('Agent started:', data.instruction);
});

eventSource.addEventListener('think', (e) => {
  const data = JSON.parse(e.data);
  appendToUI(`Step ${data.stepNumber}: ${data.thinking}`);
});

eventSource.addEventListener('action', (e) => {
  const data = JSON.parse(e.data);
  for (const tc of data.toolCalls) {
    appendToUI(`  → ${tc.tool}(${JSON.stringify(tc.args)})`);
  }
});

eventSource.addEventListener('result', (e) => {
  const data = JSON.parse(e.data);
  showResult(data.result);
});

eventSource.addEventListener('done', (e) => {
  const data = JSON.parse(e.data);
  eventSource.close();
  console.log('Task finished:', data.status);
});

eventSource.addEventListener('error', (e) => {
  if (e.data) {
    const data = JSON.parse(e.data);
    console.warn('Agent error:', data.message);
  }
});
```

### 8.4 Dashboard Integration

The existing `public/index.html` dashboard can be extended with an "Agent" tab that:

1. Shows a text input for natural language instructions
2. A "Run Agent" button that POSTs to `/agent/run`
3. A live stream panel that consumes the SSE stream and renders:
   - Thinking blocks (collapsible, shows LLM reasoning)
   - Action blocks (shows tool calls with icons)
   - Result block (final formatted output)
4. A VNC viewer alongside so users can watch the browser in real time
5. An "Abort" button that POSTs to `/agent/abort/:id`

---

## 9. Agent State Persistence

### 9.1 State Layers

```
┌─────────────────────────────────────────────────┐
│ Layer 1: In-Memory (activeTasks Map)            │
│ - EventEmitter for SSE streaming                │
│ - AbortController for cancellation              │
│ - Lives only while task is running              │
├─────────────────────────────────────────────────┤
│ Layer 2: SQLite (agentStore)                    │
│ - agent_tasks: task metadata + result           │
│ - agent_steps: per-step observations/actions    │
│ - agent_conversations: chat history             │
│ - Survives container restarts                   │
│ - Auto-cleaned after configurable TTL           │
├─────────────────────────────────────────────────┤
│ Layer 3: Browser Session (sessionStore)         │
│ - Cookies and localStorage per agent session    │
│ - Managed by existing sessionManager.ts         │
│ - Agent sessions use "agent-*" prefix           │
│ - Survives container restarts                   │
└─────────────────────────────────────────────────┘
```

### 9.2 Container Restart Recovery

If the container restarts while an agent task is running:
- The in-memory task state is lost
- The task status in SQLite remains `running`
- On startup, `agentStore` can detect stale running tasks and mark them as `failed`
- The browser session state is preserved by `sessionStore.ts`
- The client's SSE connection drops; `EventSource` auto-reconnects
- Reconnecting to `/agent/stream/:id` returns a `done` event with `status: failed`

---

## 10. Dashboard Integration

### Agent Panel Wireframe

```
┌──────────────────────────────────────────────────────────┐
│  FrontBrowser Dashboard           [API Key: ****1234]    │
├────────┬────────┬──────┬────────┬───────────────────────-┤
│ Script │ VNC    │ Agent │ Sessions │ Admin                │
├────────┴────────┴──────┴────────┴───────────────────────-┤
│                                                          │
│  ┌─────────────────────────────────────────────────┐     │
│  │ What would you like the agent to do?            │     │
│  │ ┌─────────────────────────────────────────────┐ │     │
│  │ │ Find the cheapest flight from AMS to NYC    │ │     │
│  │ │ next month on Google Flights                │ │     │
│  │ └─────────────────────────────────────────────┘ │     │
│  │                              [Run Agent] [Abort]│     │
│  └─────────────────────────────────────────────────┘     │
│                                                          │
│  Agent Progress:                     VNC Preview:        │
│  ┌──────────────────────────┐  ┌───────────────────┐     │
│  │ Step 1: Navigate         │  │                   │     │
│  │  → navigate(google.com/  │  │  [Live VNC feed]  │     │
│  │    flights)              │  │                   │     │
│  │  ✓ Navigated to...      │  │                   │     │
│  │                          │  │                   │     │
│  │ Step 2: Search           │  │                   │     │
│  │  ▸ Thinking: "I see the  │  │                   │     │
│  │    departure field..."   │  │                   │     │
│  │  → type(e5, "Amsterdam") │  └───────────────────┘     │
│  │  → type(e8, "New York")  │                            │
│  │  → click(e12)            │  Recent Tasks:             │
│  │  ✓ Search submitted      │  ┌───────────────────┐     │
│  │                          │  │ ✓ Find flights... │     │
│  │ Step 3: Extract          │  │ ✓ Compare prices..│     │
│  │  ▸ Thinking: "Results    │  │ ✗ Login to...     │     │
│  │    are loading..."       │  └───────────────────┘     │
│  │  → wait(2000)            │                            │
│  │  → extract_content(json) │                            │
│  │  ✓ Extracted 15 results  │                            │
│  │                          │                            │
│  │ ═══ Result ═══           │                            │
│  │ Cheapest flight:         │                            │
│  │ KLM AMS→JFK $342 (Mar 15│                            │
│  └──────────────────────────┘                            │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

---

## 11. Security Considerations

### 11.1 Tenant Isolation

- Agent tasks run within the existing per-tenant browser isolation (separate Xvfb + BrowserContext).
- Agent sessions use a distinct prefix (`agent-*`) to prevent interference with user sessions.
- The `getTaskStatus` and `handleAgentStream` handlers verify `task.tenantId === ctx.tenantId` before returning data.

### 11.2 Rate Limiting

- `/agent/run` is rate-limited to 5 requests per minute per tenant (agent tasks are expensive).
- `/agent/chat` is rate-limited to 20 requests per minute per tenant.
- The max-steps limit (default 25) prevents runaway tasks.
- Per-step timeout (default 60s) prevents individual tool calls from hanging.

### 11.3 Input Validation

- The `instruction` field is validated as a non-empty string.
- Tool arguments are validated by the tool handlers (e.g., URLs are passed to `page.goto()` which handles validation).
- The agent never executes arbitrary user code — it only calls predefined tools. This is fundamentally different from `/run` which executes user-provided scripts in a VM sandbox.

### 11.4 LLM Output Safety

- Tool call arguments from the LLM are parsed and validated before execution.
- The `done` tool result is returned as-is to the client (the LLM could include harmful content, but this is equivalent to any LLM chat response).
- No sensitive data (API keys, internal paths) is included in the system prompt.

### 11.5 Cost Control

- The model router uses cheaper models for simple tasks (extraction, classification).
- The max-steps limit caps per-task LLM API costs.
- Rate limiting prevents abuse.
- Cost logging (tokens used per task) enables monitoring.

---

## 12. Implementation Roadmap

### Phase 1: Core Agent Loop (Estimated: 3-4 days)

1. Add agent types to `types.ts`
2. Add agent config to `config.ts`
3. Implement `agentStore.ts` (SQLite persistence)
4. Implement `modelRouter.ts` (OpenAI provider first)
5. Implement `agentTools.ts` (navigate, click, type, extract, done)
6. Implement `agentOrchestrator.ts` (observe-think-act loop)
7. Implement `routes/agent.ts` (POST /agent/run, GET /agent/stream, GET /agent/status)
8. Wire routes into `cdpProxy.ts`
9. Initialize agent store in `index.ts`

### Phase 2: Refinement (Estimated: 2-3 days)

10. Add remaining tools (scroll, screenshot, go_back, select_option)
11. Add Anthropic provider to `modelRouter.ts`
12. Implement `/agent/chat` with conversation persistence
13. Implement `/agent/abort` and graceful cancellation
14. Add agent rate limits
15. Handle edge cases (page crashes, navigation failures, empty pages)

### Phase 3: Dashboard (Estimated: 2-3 days)

16. Add "Agent" tab to `public/index.html`
17. Implement SSE client with live event rendering
18. Side-by-side VNC viewer + agent progress
19. Task history panel
20. Abort button

### Phase 4: Optimization (Ongoing)

21. Tune system prompts based on real-world testing
22. Add screenshot-based observation as fallback for complex pages
23. Implement conversation memory across tasks (same session)
24. Add cost tracking and per-tenant usage limits
25. Explore streaming LLM responses (token-by-token thinking display)

---

## 13. Research Sources

This proposal was informed by the following research:

### AI Agent Architecture
- [Understanding AI Agents through the Thought-Action-Observation Cycle — Hugging Face](https://huggingface.co/learn/agents-course/en/unit1/agent-steps-and-structure)
- [The Agentic Loop Explained — Ikangai](https://www.ikangai.com/the-agentic-loop-explained-what-every-pm-should-know-about-how-ai-agents-actually-work/)
- [The Perceive-Think-Act Loop in Agentic AI — DataFlair](https://data-flair.training/blogs/agent-loop-in-agentic-ai/)

### Browser Agent Patterns
- [AI Web Agents: Complete Guide to Intelligent Browser Automation — Skyvern](https://www.skyvern.com/blog/ai-web-agents-complete-guide-to-intelligent-browser-automation-november-2025/)
- [Playwright MCP: AI-Powered Browser Automation — Medium](https://medium.com/@bluudit/playwright-mcp-comprehensive-guide-to-ai-powered-browser-automation-in-2025-712c9fd6cffa)
- [Microsoft Playwright MCP Server — GitHub](https://github.com/microsoft/playwright-mcp)
- [Closing the Agent Loop — Sawyer Hood](https://www.sawyerhood.com/blog/closing-the-agent-loop)

### Streaming and SSE
- [Streaming AI Agents Responses with Server-Sent Events — Medium](https://akanuragkumar.medium.com/streaming-ai-agents-responses-with-server-sent-events-sse-a-technical-case-study-f3ac855d0755)
- [How to Stream LLM Responses Using SSE — Apidog](https://apidog.com/blog/stream-llm-responses-using-sse/)
- [AI SDK UI: Stream Protocols — Vercel](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol)
- [Cloudflare Agents: HTTP and Server-Sent Events](https://developers.cloudflare.com/agents/api-reference/http-sse/)

### Agent-User Interaction Protocol
- [AG-UI: Agent-User Interaction Protocol — Codecademy](https://www.codecademy.com/article/ag-ui-agent-user-interaction-protocol)
- [AG-UI Events Documentation](https://docs.ag-ui.com/concepts/events)
- [Master the 17 AG-UI Event Types — CopilotKit](https://www.copilotkit.ai/blog/master-the-17-ag-ui-event-types-for-building-agents-the-right-way)

### AI API Design
- [Building AI API Interfaces in 2025 — APILayer](https://blog.apilayer.com/building-ai-api-interfaces-in-2025-from-rest-to-ai-optimized-design/)
- [How to Prepare Your API for AI Agents — The New Stack](https://thenewstack.io/how-to-prepare-your-api-for-ai-agents/)
- [OpenAI Streaming API Responses](https://developers.openai.com/api/docs/guides/streaming-responses/)

### Model Routing
- [Model Routing in AI — Medium](https://medium.com/@simsketch/model-routing-in-ai-getting-the-right-request-to-the-right-model-dd21bab7c129)
- [Multi-LLM Routing Strategies — AWS](https://aws.amazon.com/blogs/machine-learning/multi-llm-routing-strategies-for-generative-ai-applications-on-aws/)
- [Intelligent LLM Routing: Multi-Model AI — Swfte](https://www.swfte.com/blog/intelligent-llm-routing-multi-model-ai)

### Agent State and Persistence
- [OpenAI Agents SDK Sessions](https://openai.github.io/openai-agents-python/sessions/)
- [AI Agent Memory: Build Stateful AI Systems — Redis](https://redis.io/blog/ai-agent-memory-stateful-systems/)
- [How to Add Persistence to AI Agents — The New Stack](https://thenewstack.io/how-to-add-persistence-and-long-term-memory-to-ai-agents/)

### Anthropic Computer Use
- [Computer Use Tool — Claude API Docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
- [Building Agents with the Claude Agent SDK — Anthropic](https://www.anthropic.com/engineering/building-agents-with-the-claude-agent-sdk)
- [Computer Use Demo Loop — GitHub](https://github.com/anthropics/claude-quickstarts/blob/main/computer-use-demo/computer_use_demo/loop.py)

### Vercel AI SDK
- [AI SDK 6 — Vercel](https://vercel.com/blog/ai-sdk-6)
- [How to Build AI Agents with Vercel — Vercel KB](https://vercel.com/kb/guide/how-to-build-ai-agents-with-vercel-and-the-ai-sdk)
- [AI SDK Foundations: Streaming — Vercel](https://ai-sdk.dev/docs/foundations/streaming)
