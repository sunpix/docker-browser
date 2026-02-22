# Browser Agent — Implementation Plan

## Dependencies

Add to `browser/server/package.json`:

```json
{
  "dependencies": {
    "ai": "^4.x",
    "@ai-sdk/openai": "^1.x",
    "@ai-sdk/anthropic": "^1.x",
    "zod": "^3.x"
  }
}
```

Note: `openai` (the raw SDK) is already installed but we won't use it directly — the Vercel AI SDK's `@ai-sdk/openai` wraps it with a unified interface. `@ai-sdk/anthropic` is optional (only needed if using Claude models).

## Environment Variables

Add to `.env`:

```bash
# Agent
AGENT_ENABLED=true
AGENT_MODEL=gpt-5.2                       # Default LLM for agent reasoning
AGENT_MAX_STEPS=25                        # Max iterations per task
AGENT_TIMEOUT_MS=300000                   # Total task timeout (5 min)
# ANTHROPIC_API_KEY=                      # Only needed for Claude models
```

Add to `docker-compose.yml` browser service environment:

```yaml
- AGENT_ENABLED=${AGENT_ENABLED:-true}
- AGENT_MODEL=${AGENT_MODEL:-gpt-5.2}
- AGENT_MAX_STEPS=${AGENT_MAX_STEPS:-25}
- AGENT_TIMEOUT_MS=${AGENT_TIMEOUT_MS:-300000}
- ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY:-}  # optional
```

## Phase 1: Foundation

### 1.1 Modify `services/config.ts`

Add agent configuration fields:

```typescript
// Add to Config interface and config object:
agentEnabled: process.env.AGENT_ENABLED !== 'false',
agentModel: process.env.AGENT_MODEL || 'gpt-5.2',
agentMaxSteps: parseInt(process.env.AGENT_MAX_STEPS || '') || 25,
agentTimeoutMs: parseInt(process.env.AGENT_TIMEOUT_MS || '') || 300000,
anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,  // optional, for Claude models

// Add to rateLimits:
agentRun: { windowMs: 60000, max: 5 },
```

### 1.2 Modify `services/types.ts`

Add agent type definitions:

```typescript
// ─── Agent Types ───

export type AgentTaskStatus = 'running' | 'completed' | 'failed' | 'aborted';

export interface AgentTask {
  taskId: string;
  tenantId: string;
  sessionId: string;
  instruction: string;
  status: AgentTaskStatus;
  result: string | null;
  error: string | null;
  stepCount: number;
  model: string;
  vpn?: string;
  createdAt: number;
  completedAt: number | null;
}

export interface AgentStepEvent {
  stepNumber: number;
  thinking: string | null;
  tools: Array<{ name: string; args: Record<string, unknown> }>;
  results: Array<{ name: string; success: boolean; summary: string }>;
}

export interface AgentEvent {
  type: 'started' | 'action' | 'error' | 'result' | 'done';
  taskId: string;
  data: Record<string, unknown>;
}
```

## Phase 2: Core Services

### 2.1 Create `services/agentTools.ts`

~250 lines. Tool definitions with Zod schemas + handlers.

**Key responsibilities:**
- Define 11 tools as Vercel AI SDK `tool()` objects
- Each handler receives a `ToolContext` with `{ page, tenantId, sessionId, currentRefMap }`
- Ref resolution via CDP (`DOM.getBoxModel` → coordinates → `Input.dispatchMouseEvent`)
- Auto-snapshot after interaction tools (click, type, navigate)
- Error handling with recovery guidance in messages

**Structure:**
```typescript
import { tool } from 'ai';
import { z } from 'zod';

export function createAgentTools(ctx: ToolContext) {
  // Mutable ref to the latest snapshot's refMap
  let currentRefMap: Map<string, RefEntry> = new Map();
  let currentSnapshotVersion = 0;

  async function takeSnapshot(page: Page, mode?: string): Promise<string> {
    const result = await getEnrichedSnapshot(page, { mode: mode || 'viewport' });
    currentRefMap = result.refMap;
    currentSnapshotVersion++;
    return formatSnapshotResult(result);
  }

  return {
    snapshot: tool({ ... execute: () => takeSnapshot(ctx.page) }),
    navigate: tool({ ... execute: async ({ url }) => {
      await ctx.page.goto(url, { waitUntil: 'domcontentloaded' });
      return takeSnapshot(ctx.page);
    }}),
    click: tool({ ... execute: async ({ ref }) => {
      await clickByRef(ctx.page, ref, currentRefMap);
      return takeSnapshot(ctx.page);
    }}),
    // ... etc
  };
}
```

### 2.2 Create `services/agentLoop.ts`

~200 lines. Core agent loop using Vercel AI SDK.

**Key responsibilities:**
- Create model instance from config (openai by default, anthropic optional)
- Build system prompt
- Call `generateText({ maxSteps, tools, onStepFinish })`
- Emit SSE events via EventEmitter
- Handle timeouts and abort signals
- Persist task state to agentStore

**Structure:**
```typescript
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai';
import { anthropic } from '@ai-sdk/anthropic';
import { EventEmitter } from 'events';
import { createAgentTools } from './agentTools.js';

export async function runAgentTask(options: {
  instruction: string;
  tenantId: string;
  sessionId: string;
  taskId: string;
  maxSteps: number;
  model: string;
  emitter: EventEmitter;
  signal: AbortSignal;
}): Promise<{ result: string | null; steps: number; error: string | null }> {

  const page = await getPage(options.tenantId, options.sessionId);
  const tools = createAgentTools({ page, tenantId: options.tenantId, sessionId: options.sessionId });
  const model = resolveModel(options.model);

  let stepNumber = 0;

  const result = await generateText({
    model,
    system: SYSTEM_PROMPT,
    prompt: options.instruction,
    tools,
    maxSteps: options.maxSteps,
    abortSignal: options.signal,
    onStepFinish: (step) => {
      stepNumber++;
      options.emitter.emit('event', {
        type: 'action',
        taskId: options.taskId,
        data: {
          stepNumber,
          thinking: step.text || null,
          tools: (step.toolCalls || []).map(tc => ({ name: tc.toolName, args: tc.args })),
          results: (step.toolResults || []).map(tr => ({
            name: tr.toolName,
            success: !tr.result?.error,
            summary: summarize(tr.result, 200),
          })),
        },
      });
    },
  });

  return {
    result: result.text || null,
    steps: stepNumber,
    error: null,
  };
}

function resolveModel(modelId: string) {
  if (modelId.startsWith('claude')) return anthropic(modelId);  // requires ANTHROPIC_API_KEY
  return openai(modelId);  // default: gpt-5.2
}
```

### 2.3 Create `services/agentStore.ts`

~120 lines. SQLite persistence.

**Tables:**
```sql
CREATE TABLE IF NOT EXISTS agent_tasks (
  task_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  instruction TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  result TEXT,
  error TEXT,
  step_count INTEGER DEFAULT 0,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_tenant
  ON agent_tasks(tenant_id, created_at DESC);
```

**Functions:**
- `initAgentStore()` — create tables
- `saveTask(task)` — insert/update task
- `loadTask(taskId)` — get task by ID
- `completeTask(taskId, status, result, error, stepCount)` — mark done
- `listTasks(tenantId, limit)` — list recent tasks
- `cleanupOldTasks(maxAgeDays)` — auto-cleanup

## Phase 3: HTTP Layer

### 3.1 Create `routes/agent.ts`

~180 lines. Route handlers for all agent endpoints.

**Handlers:**
- `handleAgentRun` — validate input, create task, start loop async, return 202
- `handleAgentStream` — SSE connection, pipe EventEmitter events to response
- `handleAgentStatus` — load task from store, return JSON
- `handleAgentAbort` — signal abort controller, return confirmation
- `handleAgentTasks` — list tasks from store

### 3.2 Modify `routes/cdpProxy.ts` or route registration

Wire agent routes into the existing HTTP server:

```typescript
// In the tenant-auth section of route handling:
if (path === '/agent/run' && method === 'POST') { ... }
if (path === '/agent/tasks' && method === 'GET') { ... }
if (path.startsWith('/agent/stream/') && method === 'GET') { ... }
if (path.startsWith('/agent/status/') && method === 'GET') { ... }
if (path.startsWith('/agent/abort/') && method === 'POST') { ... }
```

### 3.3 Modify `index.ts`

Initialize agent store on startup:

```typescript
import { initAgentStore } from './services/agentStore.js';
// In startup sequence:
initAgentStore();
```

## Phase 4: Integration & Polish

### 4.1 Active Task Management

Track running tasks in memory for abort and SSE streaming:

```typescript
// In agentLoop.ts:
const activeTasks = new Map<string, {
  emitter: EventEmitter;
  abortController: AbortController;
  tenantId: string;
}>();
```

### 4.2 Cleanup on Container Restart

On startup, mark any `running` tasks as `failed`:

```typescript
// In initAgentStore():
db.prepare("UPDATE agent_tasks SET status = 'failed', error = 'Container restarted' WHERE status = 'running'").run();
```

### 4.3 Update CLAUDE.md

Add agent endpoints to the documentation table.

## File Summary

| Action | File | Lines | Description |
|--------|------|------:|-------------|
| Create | `services/agentTools.ts` | ~250 | Tool definitions + ref-based CDP handlers |
| Create | `services/agentLoop.ts` | ~200 | Agent loop using Vercel AI SDK |
| Create | `services/agentStore.ts` | ~120 | SQLite persistence for tasks |
| Create | `routes/agent.ts` | ~180 | HTTP + SSE endpoint handlers |
| Modify | `services/config.ts` | +15 | Agent env vars |
| Modify | `services/types.ts` | +30 | Agent type definitions |
| Modify | `index.ts` | +5 | Init agent store |
| Modify | `cdpProxy.ts` or routing | +20 | Wire agent routes |
| Modify | `package.json` | +4 | Add dependencies |
| Modify | `.env` | +5 | Agent env vars |
| Modify | `docker-compose.yml` | +5 | Pass env vars to container |
| **Total** | | **~830** | |

## Dependency Graph

```
Phase 1 (config.ts, types.ts, package.json)
    │
    ▼
Phase 2 (agentTools.ts, agentLoop.ts, agentStore.ts)
    │        ▲
    │        │ uses
    │   snapshotBuilder.ts (existing)
    │   contentExtractor.ts (existing)
    │   sessionManager.ts (existing)
    │
    ▼
Phase 3 (routes/agent.ts, routing)
    │
    ▼
Phase 4 (integration, cleanup, docs)
```

## Testing Strategy

### Unit Tests (vitest)

- `agentTools.test.ts` — Test ref resolution, snapshot formatting, error messages (mock CDP session)
- `agentStore.test.ts` — Test CRUD operations, cleanup

### Integration Tests

- Start agent task via `/agent/run` with a mock LLM
- Verify SSE events via `/agent/stream/:id`
- Test abort via `/agent/abort/:id`
- Test stale running task cleanup on restart

### Manual E2E Tests

1. "Go to example.com and tell me what the page says"
2. "Go to news.ycombinator.com and find the top 3 stories"
3. "Go to google.com, search for 'FrontBrowser', and extract the first 5 results"
4. "Navigate to a form page, fill in name and email, and submit"

## Risk Mitigation

| Risk | Mitigation |
|------|------------|
| LLM hallucinates refs | Error messages list available refs; LLM retries with snapshot |
| Agent gets stuck in loop | Loop detection after 3 identical actions; maxSteps hard limit |
| CDP session crashes | Each tool creates its own CDP session, detaches after use |
| Token cost explosion | Snapshot compression for older steps; maxSteps limit |
| Slow tool execution | 30s timeout per tool; 5min total task timeout |
| Tenant abuse | Rate limiting (5 runs/min); maxSteps cap |
