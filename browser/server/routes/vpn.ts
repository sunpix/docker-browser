/**
 * VPN Route Handlers
 * /vpn/configs, /vpn/slots, /vpn/status, /vpn/switch
 */

import { listConfigs as listVpnConfigs, listSlots as listVpnSlots } from '../services/vpnManager.js';
import { getTenant, switchTenantVpn } from '../services/tenantBrowser.js';
import { readBody } from './helpers.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext } from '../services/types.js';

export async function handleVpnConfigs(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const configs = await listVpnConfigs();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(configs));
  } catch (err: any) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'VPN API not available', details: err.message }));
  }
}

export async function handleVpnSlots(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const slots = await listVpnSlots();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(slots));
  } catch (err: any) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'VPN API not available', details: err.message }));
  }
}

export async function handleVpnStatus(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  const slot = getTenant(ctx.tenantId);
  const vpn = slot?.vpnSlot
    ? { config: slot.vpnSlot.config, socksProxy: slot.vpnSlot.socksProxy }
    : null;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ vpn }));
}

export async function handleVpnSwitch(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const body = await readBody(req);
    const vpnConfig = body.config !== undefined ? body.config : null;
    const result = await switchTenantVpn(ctx.tenantId, vpnConfig);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (err: any) {
    const status = err.message.includes('not found') ? 404 : 500;
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}
