/**
 * VPN Manager — Client for the VPN slot API running in the wireguard container.
 *
 * The wireguard container exposes a shell-based HTTP API on 127.0.0.1:9980
 * (same network namespace via docker-compose `network_mode: service:wireguard`).
 * Each slot is an isolated network namespace with its own WireGuard tunnel
 * and a SOCKS5 proxy for browser traffic.
 */

const VPN_API_BASE = `http://127.0.0.1:${process.env.VPN_API_PORT || 9980}`;
const REQUEST_TIMEOUT_MS = 30000; // VPN slot creation can take a few seconds

/** @type {Map<string, { slotId: number, config: string, socksProxy: string }>} tenantId → slot info */
const tenantSlots = new Map();

/**
 * Make a request to the VPN slot API.
 * @param {string} path
 * @param {{ method?: string, body?: object }} [opts]
 * @returns {Promise<any>}
 */
async function vpnApiRequest(path, opts = {}) {
  const { method = 'GET', body } = opts;
  const url = `${VPN_API_BASE}${path}`;

  const fetchOpts = {
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };

  if (body) {
    fetchOpts.headers = { 'Content-Type': 'application/json' };
    fetchOpts.body = JSON.stringify(body);
  }

  const res = await fetch(url, fetchOpts);
  const text = await res.text();

  let data;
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

/**
 * Assign a VPN slot for a tenant.
 * @param {string} tenantId
 * @param {string | null} [preferredConfig] — e.g., 'nl-ams-wg-003'
 * @returns {Promise<{ slotId: number, config: string, socksProxy: string }>}
 */
export async function assignSlot(tenantId, preferredConfig = null) {
  // Return existing assignment if tenant already has a slot
  if (tenantSlots.has(tenantId)) {
    return tenantSlots.get(tenantId);
  }

  const query = preferredConfig ? `?config=${encodeURIComponent(preferredConfig)}` : '';
  const result = await vpnApiRequest(`/slots/assign${query}`, { method: 'POST' });

  const slotInfo = {
    slotId: result.slotId,
    config: result.config,
    socksProxy: result.socksProxy,
  };

  tenantSlots.set(tenantId, slotInfo);
  console.log(`[VPN] Assigned slot ${slotInfo.slotId} (${slotInfo.config}) to tenant "${tenantId}" → socks5://${slotInfo.socksProxy}`);
  return slotInfo;
}

/**
 * Release a VPN slot for a tenant.
 * @param {string} tenantId
 */
export async function releaseSlot(tenantId) {
  const slotInfo = tenantSlots.get(tenantId);
  if (!slotInfo) return;

  try {
    await vpnApiRequest(`/slots/${slotInfo.slotId}`, { method: 'DELETE' });
    console.log(`[VPN] Released slot ${slotInfo.slotId} (${slotInfo.config}) for tenant "${tenantId}"`);
  } catch (err) {
    console.error(`[VPN] Failed to release slot ${slotInfo.slotId} for tenant "${tenantId}":`, err.message);
  }

  tenantSlots.delete(tenantId);
}

/**
 * List available VPN config names.
 * @returns {Promise<string[]>}
 */
export async function listConfigs() {
  return vpnApiRequest('/configs');
}

/**
 * List active VPN slots.
 * @returns {Promise<Array<{ slotId: number, config: string, socksProxy: string, running: boolean }>>}
 */
export async function listSlots() {
  return vpnApiRequest('/slots');
}

/**
 * Get VPN slot info for a tenant (without creating).
 * @param {string} tenantId
 * @returns {{ slotId: number, config: string, socksProxy: string } | undefined}
 */
export function getTenantSlot(tenantId) {
  return tenantSlots.get(tenantId);
}

/**
 * Hot-swap a tenant's VPN config inside their existing slot (no proxy restart).
 * @param {string} tenantId
 * @param {string} newConfig — config name to switch to
 * @returns {Promise<{ slotId: number, config: string, socksProxy: string }>}
 */
export async function reconfigSlot(tenantId, newConfig) {
  const slotInfo = tenantSlots.get(tenantId);
  if (!slotInfo) throw new Error('Tenant has no VPN slot');

  const query = `?config=${encodeURIComponent(newConfig)}`;
  const result = await vpnApiRequest(`/slots/${slotInfo.slotId}/switch${query}`, { method: 'POST' });

  slotInfo.config = result.config;
  console.log(`[VPN] Reconfigured slot ${slotInfo.slotId} → ${result.config} for tenant "${tenantId}"`);
  return slotInfo;
}

/**
 * Switch a tenant's VPN slot: release current and assign new.
 * @param {string} tenantId
 * @param {string | null} newConfig — config name to switch to, or null to disconnect
 * @returns {Promise<{ slotId: number, config: string, socksProxy: string } | null>}
 */
export async function switchSlot(tenantId, newConfig) {
  await releaseSlot(tenantId);
  if (!newConfig) return null;
  return assignSlot(tenantId, newConfig);
}

/**
 * List active VPN slots enriched with tenant assignment info.
 * @returns {Promise<Array<{ slotId: number, config: string, socksProxy: string, running: boolean, tenantId: string | null }>>}
 */
export async function listSlotsWithTenants() {
  const slots = await listSlots();
  // Build reverse map: slotId → tenantId
  const slotToTenant = new Map();
  for (const [tenantId, info] of tenantSlots) {
    slotToTenant.set(info.slotId, tenantId);
  }
  return slots.map(s => ({
    ...s,
    tenantId: slotToTenant.get(s.slotId) || null,
  }));
}

/**
 * Find which tenant is assigned to a given slot ID.
 * @param {number} slotId
 * @returns {string | null}
 */
export function findTenantBySlot(slotId) {
  for (const [tenantId, info] of tenantSlots) {
    if (info.slotId === slotId) return tenantId;
  }
  return null;
}

/**
 * Reconnect a VPN slot (destroy + recreate with same config).
 * @param {number} slotId
 * @returns {Promise<object>}
 */
export async function reconnectSlot(slotId) {
  return vpnApiRequest(`/slots/${slotId}/reconnect`, { method: 'POST' });
}

/**
 * Check if the VPN API is available.
 * @returns {Promise<boolean>}
 */
export async function isVpnApiAvailable() {
  try {
    await vpnApiRequest('/configs');
    return true;
  } catch {
    return false;
  }
}
