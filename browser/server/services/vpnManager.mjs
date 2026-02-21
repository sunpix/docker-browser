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
