/**
 * VPN Manager — Client for the VPN slot API running in the wireguard container.
 */

import { config } from './config.js';
import { createLogger } from './logger.js';
import type { VpnSlotInfo } from './types.js';

const log = createLogger('VPN');
const VPN_API_BASE = `http://127.0.0.1:${config.vpnApiPort}`;
const REQUEST_TIMEOUT_MS = 30000;

const tenantSlots = new Map<string, VpnSlotInfo>();

interface VpnSlotStatus extends VpnSlotInfo {
  running: boolean;
}

interface VpnSlotWithTenant extends VpnSlotStatus {
  tenantId: string | null;
}

async function vpnApiRequest(path: string, opts: { method?: string; body?: object } = {}): Promise<any> {
  const { method = 'GET', body } = opts;
  const url = `${VPN_API_BASE}${path}`;

  const fetchOpts: RequestInit = {
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };

  if (body) {
    fetchOpts.headers = { 'Content-Type': 'application/json' };
    fetchOpts.body = JSON.stringify(body);
  }

  const res = await fetch(url, fetchOpts);
  const text = await res.text();

  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`VPN API returned invalid JSON: ${text}`);
  }

  if (data.error) {
    throw new Error(`VPN API error: ${data.error}`);
  }

  return data;
}

export async function assignSlot(tenantId: string, preferredConfig: string | null = null): Promise<VpnSlotInfo> {
  // Return existing assignment if tenant already has a slot
  if (tenantSlots.has(tenantId)) {
    return tenantSlots.get(tenantId)!;
  }

  const query = preferredConfig ? `?config=${encodeURIComponent(preferredConfig)}` : '';
  const result = await vpnApiRequest(`/slots/assign${query}`, { method: 'POST' });

  const slotInfo: VpnSlotInfo = {
    slotId: result.slotId,
    config: result.config,
    socksProxy: result.socksProxy,
  };

  tenantSlots.set(tenantId, slotInfo);
  log.info(`Assigned slot ${slotInfo.slotId} (${slotInfo.config}) to tenant "${tenantId}" → socks5://${slotInfo.socksProxy}`);
  return slotInfo;
}

export async function releaseSlot(tenantId: string): Promise<void> {
  const slotInfo = tenantSlots.get(tenantId);
  if (!slotInfo) return;

  try {
    await vpnApiRequest(`/slots/${slotInfo.slotId}`, { method: 'DELETE' });
    log.info(`Released slot ${slotInfo.slotId} (${slotInfo.config}) for tenant "${tenantId}"`);
  } catch (err: any) {
    log.error(`Failed to release slot ${slotInfo.slotId} for tenant "${tenantId}":`, err.message);
  }

  tenantSlots.delete(tenantId);
}

export async function listConfigs(): Promise<string[]> {
  return vpnApiRequest('/configs');
}

export async function listSlots(): Promise<VpnSlotStatus[]> {
  return vpnApiRequest('/slots');
}

export function getTenantSlot(tenantId: string): VpnSlotInfo | undefined {
  return tenantSlots.get(tenantId);
}

export async function reconfigSlot(tenantId: string, newConfig: string): Promise<VpnSlotInfo> {
  const slotInfo = tenantSlots.get(tenantId);
  if (!slotInfo) throw new Error('Tenant has no VPN slot');

  const query = `?config=${encodeURIComponent(newConfig)}`;
  const result = await vpnApiRequest(`/slots/${slotInfo.slotId}/switch${query}`, { method: 'POST' });

  slotInfo.config = result.config;
  log.info(`Reconfigured slot ${slotInfo.slotId} → ${result.config} for tenant "${tenantId}"`);
  return slotInfo;
}

export async function switchSlot(tenantId: string, newConfig: string | null): Promise<VpnSlotInfo | null> {
  await releaseSlot(tenantId);
  if (!newConfig) return null;
  return assignSlot(tenantId, newConfig);
}

export async function listSlotsWithTenants(): Promise<VpnSlotWithTenant[]> {
  const slots = await listSlots();
  const slotToTenant = new Map<number, string>();
  for (const [tenantId, info] of tenantSlots) {
    slotToTenant.set(info.slotId, tenantId);
  }
  return slots.map(s => ({
    ...s,
    tenantId: slotToTenant.get(s.slotId) || null,
  }));
}

export function findTenantBySlot(slotId: number): string | null {
  for (const [tenantId, info] of tenantSlots) {
    if (info.slotId === slotId) return tenantId;
  }
  return null;
}

export async function releaseOrphanedSlot(): Promise<boolean> {
  const slots = await listSlotsWithTenants();
  const orphan = slots.find(s => !s.tenantId);
  if (!orphan) return false;

  await vpnApiRequest(`/slots/${orphan.slotId}`, { method: 'DELETE' });
  log.info(`Released orphaned VPN slot ${orphan.slotId} (${orphan.config})`);
  return true;
}

export async function reconnectSlot(slotId: number): Promise<object> {
  return vpnApiRequest(`/slots/${slotId}/reconnect`, { method: 'POST' });
}

export async function isVpnApiAvailable(): Promise<boolean> {
  try {
    await vpnApiRequest('/configs');
    return true;
  } catch {
    return false;
  }
}
