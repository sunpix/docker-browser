/**
 * Agent Route Handlers
 * /agent/run, /agent/stream/:id, /agent/status/:id, /agent/abort/:id, /agent/tasks
 */

import { randomBytes } from 'crypto';
import { runAgentTask, getActiveTask, abortTask } from '../services/agentLoop.js';
import { saveTask, loadTask, listTasks, loadSteps, deleteTask, deleteAllTasks } from '../services/agentStore.js';
import { config } from '../services/config.js';
import { createLogger } from '../services/logger.js';
import { readBody, getSessionId, getVpnConfig } from './helpers.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext } from '../services/types.js';

const log = createLogger('AgentRoute');

function generateTaskId(): string {
  return 'agt_' + randomBytes(6).toString('hex');
}

// --- POST /agent/run ---

export async function handleAgentRun(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext,
): Promise<void> {
  try {
    if (!config.agentEnabled) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Agent is disabled' }));
      return;
    }

    const body = await readBody(req);
    const instruction = body.instruction;

    if (!instruction || typeof instruction !== 'string' || !instruction.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing or empty "instruction" field' }));
      return;
    }

    const sessionId = getSessionId(ctx.url, body);
    const vpnConfig = getVpnConfig(ctx.url, body);
    const maxSteps = Math.min(body.maxSteps || config.agentMaxSteps, 70);
    const model = body.model || config.agentModel;
    const taskId = generateTaskId();

    // Persist initial task state
    saveTask({
      taskId,
      tenantId: ctx.tenantId,
      sessionId,
      instruction: instruction.trim(),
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

    // Start agent loop in background (don't await)
    runAgentTask({
      instruction: instruction.trim(),
      tenantId: ctx.tenantId,
      sessionId,
      taskId,
      maxSteps,
      model,
      vpn: vpnConfig || undefined,
    }).catch(err => {
      log.error(`Task ${taskId} unhandled error: ${err.message}`);
    });

    log.info(`Task ${taskId} started (tenant=${ctx.tenantId}, model=${model}, session=${sessionId})`);

    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      taskId,
      status: 'running',
      streamUrl: `/agent/stream/${taskId}`,
      statusUrl: `/agent/status/${taskId}`,
    }));
  } catch (err: any) {
    const status = err.message === 'Request body too large' ? 413
      : err.message === 'Invalid JSON' ? 400 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

// --- GET /agent/stream/:taskId ---

export async function handleAgentStream(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string,
): Promise<void> {
  // Verify task belongs to tenant
  const task = loadTask(taskId);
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

  // SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // Connected comment
  res.write(': connected\n\n');

  // If task is already complete, send done and close
  if (task.status !== 'running') {
    if (task.result) {
      res.write(`event: result\ndata: ${JSON.stringify({ result: task.result })}\n\n`);
    }
    res.write(`event: done\ndata: ${JSON.stringify({
      status: task.status, steps: task.stepCount, model: task.model,
      totalCost: task.totalCost,
      ...(task.error ? { error: task.error } : {}),
    })}\n\n`);
    res.end();
    return;
  }

  // Subscribe to active task events
  const active = getActiveTask(taskId);
  if (!active) {
    // Task is marked running but not in memory (stale state)
    res.write(`event: done\ndata: ${JSON.stringify({ status: 'failed', error: 'Task not active' })}\n\n`);
    res.end();
    return;
  }

  const onEvent = (event: any) => {
    try {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
      if (event.type === 'done') {
        cleanup();
        res.end();
      }
    } catch {
      cleanup();
    }
  };

  // Keepalive
  const keepalive = setInterval(() => {
    try { res.write(': keepalive\n\n'); } catch { cleanup(); }
  }, 15000);

  function cleanup() {
    active?.emitter.removeListener('event', onEvent);
    clearInterval(keepalive);
  }

  active.emitter.on('event', onEvent);

  // Client disconnect
  req.on('close', cleanup);
}

// --- GET /agent/status/:taskId ---

export async function handleAgentStatus(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string,
): Promise<void> {
  const task = loadTask(taskId);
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

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(task));
}

// --- POST /agent/abort/:taskId ---

export async function handleAgentAbort(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string,
): Promise<void> {
  const task = loadTask(taskId);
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
  if (task.status !== 'running') {
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Task is not running', status: task.status }));
    return;
  }

  const aborted = abortTask(taskId);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ aborted, taskId }));
}

// --- GET /agent/steps/:taskId ---

export async function handleAgentSteps(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string,
): Promise<void> {
  const task = loadTask(taskId);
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

  const steps = loadSteps(taskId);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ taskId, steps }));
}

// --- GET /agent/tasks ---

export async function handleAgentTasks(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext,
): Promise<void> {
  const limit = parseInt(ctx.url.searchParams.get('limit') || '') || 20;
  const status = ctx.url.searchParams.get('status') || undefined;
  const tasks = listTasks(ctx.tenantId, Math.min(limit, 100), status);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    tasks: tasks.map(t => ({
      taskId: t.taskId,
      instruction: t.instruction,
      status: t.status,
      steps: t.stepCount,
      model: t.model,
      createdAt: t.createdAt,
      completedAt: t.completedAt,
      totalCost: t.totalCost,
    })),
  }));
}

// --- DELETE /agent/tasks/:taskId ---

export async function handleAgentDeleteTask(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext, taskId: string,
): Promise<void> {
  const task = loadTask(taskId);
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
  if (task.status === 'running') {
    abortTask(taskId);
  }

  const deleted = deleteTask(taskId, ctx.tenantId);
  log.info(`Task ${taskId} deleted by tenant ${ctx.tenantId}`);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ deleted, taskId }));
}

// --- DELETE /agent/tasks ---

export async function handleAgentDeleteAll(
  req: IncomingMessage, res: ServerResponse, ctx: RouteContext,
): Promise<void> {
  const count = deleteAllTasks(ctx.tenantId);
  log.info(`Deleted ${count} task(s) for tenant ${ctx.tenantId}`);

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ deleted: count }));
}
