/**
 * CDP Route Handlers
 * /json/*, /cdp
 */

import { getOrCreateTenant } from '../services/tenantBrowser.js';
import { getVpnConfig } from './helpers.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext, HealthInfo } from '../services/types.js';

export async function handleJsonProxy(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const vpnConfig = getVpnConfig(ctx.url);
    const slot = await getOrCreateTenant(ctx.tenantId, { vpn: vpnConfig || undefined });
    const path = ctx.url.pathname;
    const cdpRes = await fetch(`http://127.0.0.1:${slot.cdpPort}${path}`);
    const body = await cdpRes.text();
    const wsProto = req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    const apiKey = ctx.url.searchParams.get('apiKey') || req.headers['x-api-key'];
    const qsParam = apiKey ? `?apiKey=${apiKey}` : '';
    const rewritten = body.replace(
      /ws:\/\/127\.0\.0\.1:\d+([^"]*)/g,
      `${wsProto}://${host}$1${qsParam}`
    );
    res.writeHead(cdpRes.status, { 'Content-Type': cdpRes.headers.get('content-type') || 'application/json' });
    res.end(rewritten);
  } catch {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'CDP not available' }));
  }
}

export async function handleCdpInfo(req: IncomingMessage, res: ServerResponse, getHealthInfo: () => HealthInfo, activeConnections: number): Promise<void> {
  const info = getHealthInfo();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    activeConnections,
    tenants: info.tenants,
  }, null, 2));
}
