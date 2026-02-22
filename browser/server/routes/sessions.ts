/**
 * Session Route Handlers
 * /sessions, /sessions/:id, /sessions/:id/focus
 */

import { listSessions, destroySession, focusSession } from '../services/sessionManager.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext } from '../services/types.js';

export async function handleListSessions(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(listSessions(ctx.tenantId)));
}

export async function handleFocusSession(req: IncomingMessage, res: ServerResponse, ctx: RouteContext, sessionId: string): Promise<void> {
  const ok = await focusSession(ctx.tenantId, sessionId);
  res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok }));
}

export async function handleDeleteSession(req: IncomingMessage, res: ServerResponse, ctx: RouteContext, sessionId: string): Promise<void> {
  const ok = await destroySession(ctx.tenantId, sessionId);
  res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok }));
}
