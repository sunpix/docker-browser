/**
 * Script Route Handlers
 * /run, /demos, /ai/generate
 */

import { runScript, DEMO_SCRIPTS } from '../services/scriptRunner.js';
import { generateScript } from '../services/aiService.js';
import { createLogger } from '../services/logger.js';
import { readBody, getSessionId, getVpnConfig } from './helpers.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext } from '../services/types.js';

const log = createLogger('Proxy');

export async function handleRunScript(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const body = await readBody(req);
    const timeout = body.timeout || 30000;
    const sessionId = getSessionId(ctx.url, body);
    const vpnConfig = getVpnConfig(ctx.url, body);
    log.info(`Running script (${body.code?.length || 0} chars, timeout: ${timeout}ms, session: ${sessionId}, tenant: ${ctx.tenantId}${vpnConfig ? `, vpn: ${vpnConfig}` : ''})...`);
    const result = await runScript(body.code, timeout, sessionId, ctx.tenantId, { vpn: vpnConfig || undefined });
    log.info(`Script finished in ${result.duration}ms${result.error ? ' (with error)' : ''}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err: any) {
    const status = err.message === 'Request body too large' ? 413 : 400;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

export async function handleDemos(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(DEMO_SCRIPTS));
}

export async function handleAiGenerate(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const body = await readBody(req);
    if (!body.prompt || typeof body.prompt !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing "prompt" field' }));
      return;
    }
    const code = await generateScript(body.prompt, body.currentCode);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code }));
  } catch (err: any) {
    const status = err.message === 'OPENAI_API_KEY not configured' ? 503
      : err.message === 'Request body too large' ? 413 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}
