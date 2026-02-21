/**
 * Tenant Browser Manager
 * Manages per-tenant isolated browser instances: Xvfb + openbox + x11vnc + Brave.
 * Each tenant gets its own virtual display, VNC server, and browser process.
 */

import { spawn } from 'child_process';
import { mkdirSync, existsSync, rmSync } from 'fs';
import { randomBytes } from 'crypto';
import { launchBrowser, isPortRunning } from './browserLauncher.mjs';
import { assignSlot, releaseSlot, getTenantSlot } from './vpnManager.mjs';

const TENANT_TTL_MINUTES = parseInt(process.env.TENANT_TTL_MINUTES) || 60;
const SCREEN_WIDTH = parseInt(process.env.SCREEN_WIDTH) || 1920;
const SCREEN_HEIGHT = parseInt(process.env.SCREEN_HEIGHT) || 1080;
const TENANT_DATA_BASE = '/home/user/.config/tenants';

// Port allocation bases
const BASE_DISPLAY = 100;
const BASE_VNC_PORT = 5901;
const BASE_CDP_PORT = 9223;

/**
 * @typedef {Object} TenantSlot
 * @property {string} tenantId
 * @property {number} display
 * @property {number} vncPort
 * @property {number} cdpPort
 * @property {string} userDataDir
 * @property {import('child_process').ChildProcess | null} xvfbProcess
 * @property {import('child_process').ChildProcess | null} openboxProcess
 * @property {import('child_process').ChildProcess | null} vncProcess
 * @property {import('child_process').ChildProcess[] | null} autocutselProcs
 * @property {{ process: import('child_process').ChildProcess, stop: Function } | null} browserHandle
 * @property {{ slotId: number, config: string, socksProxy: string } | null} vpnSlot
 * @property {string | null} vpnConfig - requested VPN config (for restarts)
 * @property {number} lastAccess
 * @property {boolean} starting - true while the tenant is being initialized
 * @property {boolean} stopped - true when teardown has been initiated
 */

/** @type {Map<string, TenantSlot>} */
const tenants = new Map();

/** @type {Map<string, Promise<TenantSlot>>} tenantId → in-flight creation promise */
const creating = new Map();

let nextSlotIndex = 0;
let cleanupInterval = null;

/**
 * Allocate the next available display/VNC/CDP port triple.
 */
function allocatePorts() {
  const idx = nextSlotIndex++;
  return {
    display: BASE_DISPLAY + idx,
    vncPort: BASE_VNC_PORT + idx,
    cdpPort: BASE_CDP_PORT + idx,
  };
}

/**
 * Wait for a display to become available.
 * @param {number} display
 */
async function waitForDisplay(display, timeoutMs = 10000) {
  const start = Date.now();
  const lockFile = `/tmp/.X${display}-lock`;
  while (Date.now() - start < timeoutMs) {
    if (existsSync(lockFile)) return;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Display :${display} did not start within ${timeoutMs}ms`);
}

/**
 * Spawn Xvfb for a tenant display.
 * @param {number} display
 * @returns {import('child_process').ChildProcess}
 */
function spawnXvfb(display) {
  // Clean stale lock
  try { rmSync(`/tmp/.X${display}-lock`, { force: true }); } catch {}

  const proc = spawn('Xvfb', [
    `:${display}`,
    '-screen', '0', `${SCREEN_WIDTH}x${SCREEN_HEIGHT}x24`,
    '+extension', 'RANDR',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stderr.on('data', (data) => {
    const line = data.toString().trim();
    if (line) console.log(`[xvfb:${display}] ${line}`);
  });

  return proc;
}

/**
 * Spawn openbox window manager on a display.
 * @param {number} display
 * @returns {import('child_process').ChildProcess}
 */
function spawnOpenbox(display) {
  const proc = spawn('openbox', [], {
    env: { ...process.env, DISPLAY: `:${display}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  return proc;
}

/**
 * Spawn x11vnc for a display with password authentication.
 * @param {number} display
 * @param {number} vncPort
 * @param {string} password - VNC password for this tenant
 * @returns {import('child_process').ChildProcess}
 */
function spawnVnc(display, vncPort, password) {
  const proc = spawn('x11vnc', [
    '-display', `:${display}`,
    '-rfbport', String(vncPort),
    '-forever',
    '-shared',
    '-passwd', password,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stderr.on('data', (data) => {
    const line = data.toString().trim();
    if (line && !line.includes('---') && !line.includes('LibVNCServer')) {
      console.log(`[vnc:${display}] ${line}`);
    }
  });

  return proc;
}

/**
 * Spawn autocutsel to sync X11 CLIPBOARD/PRIMARY ↔ CUTBUFFER0.
 * x11vnc uses CUTBUFFER0, but Brave uses CLIPBOARD for Ctrl+C/V.
 * @param {number} display
 * @returns {import('child_process').ChildProcess[]}
 */
function spawnAutocutsel(display) {
  const env = { ...process.env, DISPLAY: `:${display}` };
  const procs = [];

  for (const selection of ['CLIPBOARD', 'PRIMARY']) {
    const proc = spawn('autocutsel', ['-selection', selection], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stderr.on('data', (data) => {
      const line = data.toString().trim();
      if (line) console.log(`[autocutsel:${display}:${selection}] ${line}`);
    });
    procs.push(proc);
  }

  return procs;
}

/**
 * Get or create a tenant's browser environment.
 * If the tenant doesn't exist yet, spawns Xvfb + openbox + x11vnc + Brave.
 * Returns the tenant slot with port info.
 *
 * @param {string} tenantId
 * @param {{ vpn?: string }} [opts] - Optional VPN config name
 * @returns {Promise<TenantSlot>}
 */
export async function getOrCreateTenant(tenantId, opts = {}) {
  // Return existing tenant
  const existing = tenants.get(tenantId);
  if (existing && !existing.stopped) {
    existing.lastAccess = Date.now();
    return existing;
  }

  // Deduplicate concurrent creation requests
  if (creating.has(tenantId)) {
    return creating.get(tenantId);
  }

  const promise = createTenant(tenantId, opts.vpn || null);
  creating.set(tenantId, promise);
  try {
    const slot = await promise;
    return slot;
  } finally {
    creating.delete(tenantId);
  }
}

/**
 * Internal: create a new tenant slot.
 * @param {string} tenantId
 * @param {string | null} vpnConfig - optional VPN config name
 * @returns {Promise<TenantSlot>}
 */
async function createTenant(tenantId, vpnConfig = null) {
  const ports = allocatePorts();
  const userDataDir = `${TENANT_DATA_BASE}/${tenantId}/chromium`;
  const vncPassword = randomBytes(12).toString('base64url');
  mkdirSync(userDataDir, { recursive: true });

  console.log(`[Tenant] Creating tenant "${tenantId}" — display:${ports.display} VNC:${ports.vncPort} CDP:${ports.cdpPort}${vpnConfig ? ` VPN:${vpnConfig}` : ''}`);

  /** @type {TenantSlot} */
  const slot = {
    tenantId,
    ...ports,
    userDataDir,
    vncPassword,
    xvfbProcess: null,
    openboxProcess: null,
    vncProcess: null,
    autocutselProcs: null,
    browserHandle: null,
    vpnSlot: null,
    vpnConfig,
    lastAccess: Date.now(),
    starting: true,
    stopped: false,
  };

  tenants.set(tenantId, slot);

  try {
    // 0. Assign VPN slot (before browser launch)
    try {
      slot.vpnSlot = await assignSlot(tenantId, vpnConfig);
      console.log(`[Tenant] VPN assigned for "${tenantId}": ${slot.vpnSlot.config} → socks5://${slot.vpnSlot.socksProxy}`);
    } catch (err) {
      console.warn(`[Tenant] VPN assignment failed for "${tenantId}": ${err.message} — browser will use default tunnel`);
      slot.vpnSlot = null;
    }

    // 1. Start Xvfb
    slot.xvfbProcess = spawnXvfb(ports.display);
    slot.xvfbProcess.on('exit', () => {
      if (!slot.stopped) console.log(`[Tenant] Xvfb :${ports.display} exited unexpectedly`);
    });

    await waitForDisplay(ports.display);

    // 2. Start openbox
    slot.openboxProcess = spawnOpenbox(ports.display);

    // 2b. Start autocutsel (clipboard sync: CLIPBOARD/PRIMARY ↔ CUTBUFFER0)
    slot.autocutselProcs = spawnAutocutsel(ports.display);

    // 3. Start x11vnc (with per-tenant password)
    slot.vncProcess = spawnVnc(ports.display, ports.vncPort, vncPassword);

    // 4. Launch browser (with SOCKS proxy if VPN is assigned)
    slot.browserHandle = await launchBrowser({
      display: ports.display,
      cdpPort: ports.cdpPort,
      userDataDir,
      proxyServer: slot.vpnSlot?.socksProxy || undefined,
    });

    // Wire up crash auto-restart
    slot.browserHandle.onExit(() => {
      if (slot.stopped) return;
      console.log(`[Tenant] Browser for "${tenantId}" crashed, restarting in ${RESTART_DELAY_MS}ms...`);
      setTimeout(() => restartBrowser(slot), RESTART_DELAY_MS);
    });

    slot.starting = false;
    console.log(`[Tenant] Tenant "${tenantId}" ready`);
    return slot;
  } catch (err) {
    // Cleanup on failure
    console.error(`[Tenant] Failed to create tenant "${tenantId}":`, err.message);
    await destroyTenantSlot(slot);
    tenants.delete(tenantId);
    throw err;
  }
}

const RESTART_DELAY_MS = 2000;

/**
 * Restart a crashed browser on the same display/ports.
 * @param {TenantSlot} slot
 */
async function restartBrowser(slot) {
  if (slot.stopped) return;

  try {
    slot.browserHandle = await launchBrowser({
      display: slot.display,
      cdpPort: slot.cdpPort,
      userDataDir: slot.userDataDir,
      proxyServer: slot.vpnSlot?.socksProxy || undefined,
    });

    slot.browserHandle.onExit(() => {
      if (slot.stopped) return;
      console.log(`[Tenant] Browser for "${slot.tenantId}" crashed again, restarting...`);
      setTimeout(() => restartBrowser(slot), RESTART_DELAY_MS);
    });

    console.log(`[Tenant] Browser for "${slot.tenantId}" restarted successfully`);
  } catch (err) {
    console.error(`[Tenant] Failed to restart browser for "${slot.tenantId}":`, err.message);
  }
}

/**
 * Destroy a tenant's browser environment — kills all processes.
 * @param {string} tenantId
 */
export async function destroyTenant(tenantId) {
  const slot = tenants.get(tenantId);
  if (!slot) return;
  tenants.delete(tenantId);
  await destroyTenantSlot(slot);
  console.log(`[Tenant] Destroyed tenant "${tenantId}"`);
}

/**
 * Internal: kill all processes in a tenant slot.
 * @param {TenantSlot} slot
 */
async function destroyTenantSlot(slot) {
  slot.stopped = true;

  // Kill browser
  if (slot.browserHandle) {
    try { slot.browserHandle.stop(); } catch {}
    slot.browserHandle = null;
  }

  // Release VPN slot
  if (slot.vpnSlot) {
    try { await releaseSlot(slot.tenantId); } catch {}
    slot.vpnSlot = null;
  }

  // Kill VNC
  if (slot.vncProcess && !slot.vncProcess.killed) {
    try { slot.vncProcess.kill('SIGTERM'); } catch {}
    slot.vncProcess = null;
  }

  // Kill autocutsel
  if (slot.autocutselProcs) {
    for (const proc of slot.autocutselProcs) {
      if (!proc.killed) try { proc.kill('SIGTERM'); } catch {}
    }
    slot.autocutselProcs = null;
  }

  // Kill openbox
  if (slot.openboxProcess && !slot.openboxProcess.killed) {
    try { slot.openboxProcess.kill('SIGTERM'); } catch {}
    slot.openboxProcess = null;
  }

  // Kill Xvfb
  if (slot.xvfbProcess && !slot.xvfbProcess.killed) {
    try { slot.xvfbProcess.kill('SIGTERM'); } catch {}
    slot.xvfbProcess = null;
  }

  // Clean lock file
  try { rmSync(`/tmp/.X${slot.display}-lock`, { force: true }); } catch {}
}

/**
 * Get tenant info (without creating).
 * @param {string} tenantId
 * @returns {TenantSlot | undefined}
 */
export function getTenant(tenantId) {
  return tenants.get(tenantId);
}

/**
 * Check if a tenant's browser is running.
 * @param {string} tenantId
 * @returns {boolean}
 */
export function isTenantRunning(tenantId) {
  const slot = tenants.get(tenantId);
  if (!slot || slot.stopped) return false;
  return slot.browserHandle?.process && !slot.browserHandle.process.killed;
}

/**
 * Update lastAccess timestamp for a tenant.
 * @param {string} tenantId
 */
export function touchTenant(tenantId) {
  const slot = tenants.get(tenantId);
  if (slot) slot.lastAccess = Date.now();
}

/**
 * Get aggregated health info across all tenants.
 */
export function getTenantsHealth() {
  const result = [];
  for (const [id, slot] of tenants) {
    result.push({
      tenantId: id,
      display: slot.display,
      cdpPort: slot.cdpPort,
      vncPort: slot.vncPort,
      running: !slot.stopped && slot.browserHandle?.process && !slot.browserHandle.process.killed,
      starting: slot.starting,
      lastAccess: slot.lastAccess,
      idleMinutes: Math.floor((Date.now() - slot.lastAccess) / 60000),
      vpn: slot.vpnSlot ? { config: slot.vpnSlot.config, socksProxy: slot.vpnSlot.socksProxy } : null,
    });
  }
  return result;
}

/**
 * Start periodic idle cleanup.
 */
export function startCleanup() {
  stopCleanup();
  const ttlMs = TENANT_TTL_MINUTES * 60 * 1000;
  cleanupInterval = setInterval(async () => {
    const now = Date.now();
    for (const [id, slot] of tenants) {
      if (slot.starting) continue;
      if (now - slot.lastAccess > ttlMs) {
        console.log(`[Tenant] Tenant "${id}" idle for ${Math.floor((now - slot.lastAccess) / 60000)}min, destroying...`);
        await destroyTenant(id);
      }
    }
  }, 60000);
  console.log(`[Tenant] Idle cleanup started (TTL: ${TENANT_TTL_MINUTES}min)`);
}

/**
 * Stop periodic cleanup.
 */
export function stopCleanup() {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}

/**
 * Destroy all tenants (shutdown).
 */
export async function destroyAll() {
  stopCleanup();
  const ids = [...tenants.keys()];
  for (const id of ids) {
    await destroyTenant(id);
  }
  console.log('[Tenant] All tenants destroyed');
}
