/**
 * Tenant Browser Manager
 * Manages per-tenant isolated browser instances: Xvfb + openbox + x11vnc + Brave.
 * Each tenant gets its own virtual display, VNC server, and browser process.
 */

import { spawn, ChildProcess } from 'child_process';
import { mkdirSync, existsSync, rmSync } from 'fs';
import { randomBytes } from 'crypto';
import { launchBrowser, isPortRunning } from './browserLauncher.js';
import { assignSlot, releaseSlot, reconfigSlot, switchSlot, getTenantSlot, releaseOrphanedSlot } from './vpnManager.js';
import { saveTenantVpnPref, loadTenantVpnPref, deleteTenantVpnPref, deleteTenantSessions } from './sessionStore.js';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { TenantSlot, TenantHealthInfo, BrowserHandle, VpnSwitchResult } from './types.js';

const {
  tenantTtlMinutes: TENANT_TTL_MINUTES,
  screenWidth: SCREEN_WIDTH,
  screenHeight: SCREEN_HEIGHT,
  tenantDataBase: TENANT_DATA_BASE,
  baseDisplay: BASE_DISPLAY,
  baseVncPort: BASE_VNC_PORT,
  baseCdpPort: BASE_CDP_PORT,
  browserRestartDelayMs: RESTART_DELAY_MS,
  vpnSettleDelayMs: VPN_SETTLE_DELAY_MS,
} = config;

const log = createLogger('Tenant');

const tenants = new Map<string, TenantSlot>();
const creating = new Map<string, Promise<TenantSlot>>();

let nextSlotIndex = 0;
let cleanupInterval: ReturnType<typeof setInterval> | null = null;

function allocatePorts(): { display: number; vncPort: number; cdpPort: number } {
  const idx = nextSlotIndex++;
  return {
    display: BASE_DISPLAY + idx,
    vncPort: BASE_VNC_PORT + idx,
    cdpPort: BASE_CDP_PORT + idx,
  };
}

async function waitForDisplay(display: number, timeoutMs = 10000): Promise<void> {
  const start = Date.now();
  const lockFile = `/tmp/.X${display}-lock`;
  while (Date.now() - start < timeoutMs) {
    if (existsSync(lockFile)) return;
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Display :${display} did not start within ${timeoutMs}ms`);
}

function spawnXvfb(display: number): ChildProcess {
  try { rmSync(`/tmp/.X${display}-lock`, { force: true }); } catch {}

  const proc = spawn('Xvfb', [
    `:${display}`,
    '-screen', '0', `${SCREEN_WIDTH}x${SCREEN_HEIGHT}x24`,
    '+extension', 'RANDR',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stderr!.on('data', (data: Buffer) => {
    const line = data.toString().trim();
    if (line) log.info(`[xvfb:${display}] ${line}`);
  });

  return proc;
}

function spawnOpenbox(display: number): ChildProcess {
  return spawn('openbox', [], {
    env: { ...process.env, DISPLAY: `:${display}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function spawnVnc(display: number, vncPort: number, password: string): ChildProcess {
  const proc = spawn('x11vnc', [
    '-display', `:${display}`,
    '-rfbport', String(vncPort),
    '-forever',
    '-shared',
    '-passwd', password,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stderr!.on('data', (data: Buffer) => {
    const line = data.toString().trim();
    if (line && !line.includes('---') && !line.includes('LibVNCServer')) {
      log.info(`[vnc:${display}] ${line}`);
    }
  });

  return proc;
}

function spawnAutocutsel(display: number): ChildProcess[] {
  const env = { ...process.env, DISPLAY: `:${display}` };
  const procs: ChildProcess[] = [];

  for (const selection of ['CLIPBOARD', 'PRIMARY']) {
    const proc = spawn('autocutsel', ['-selection', selection], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stderr!.on('data', (data: Buffer) => {
      const line = data.toString().trim();
      if (line) log.info(`[autocutsel:${display}:${selection}] ${line}`);
    });
    procs.push(proc);
  }

  return procs;
}

/**
 * Launch browser for a slot and wire crash auto-restart.
 * Consolidates the repeated launch + onExit pattern.
 */
async function launchSlotBrowser(slot: TenantSlot, opts: { settleDelay?: boolean } = {}): Promise<void> {
  if (opts.settleDelay) await new Promise(r => setTimeout(r, VPN_SETTLE_DELAY_MS));

  slot.browserHandle = await launchBrowser({
    display: slot.display,
    cdpPort: slot.cdpPort,
    userDataDir: slot.userDataDir,
    proxyServer: slot.vpnSlot?.socksProxy ?? undefined,
  });

  slot.browserHandle.onExit(() => {
    if (slot.stopped) return;
    log.info(`Browser for "${slot.tenantId}" crashed, restarting...`);
    setTimeout(() => launchSlotBrowser(slot).catch(err =>
      log.error(`Restart failed: ${(err as Error).message}`)
    ), RESTART_DELAY_MS);
  });
}

export async function getOrCreateTenant(tenantId: string, opts: { vpn?: string } = {}): Promise<TenantSlot> {
  const existing = tenants.get(tenantId);
  if (existing && !existing.stopped) {
    existing.lastAccess = Date.now();
    return existing;
  }

  if (creating.has(tenantId)) {
    return creating.get(tenantId)!;
  }

  const promise = createTenant(tenantId, opts.vpn || null);
  creating.set(tenantId, promise);
  try {
    return await promise;
  } finally {
    creating.delete(tenantId);
  }
}

async function createTenant(tenantId: string, vpnConfig: string | null = null): Promise<TenantSlot> {
  const ports = allocatePorts();
  const userDataDir = `${TENANT_DATA_BASE}/${tenantId}/chromium`;
  const vncPassword = randomBytes(12).toString('base64url');
  mkdirSync(userDataDir, { recursive: true });

  log.info(`Creating tenant "${tenantId}" — display:${ports.display} VNC:${ports.vncPort} CDP:${ports.cdpPort}${vpnConfig ? ` VPN:${vpnConfig}` : ''}`);

  const slot: TenantSlot = {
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
    // Assign VPN slot
    if (!vpnConfig) {
      try {
        const savedPref = loadTenantVpnPref(tenantId);
        if (savedPref) {
          vpnConfig = savedPref;
          slot.vpnConfig = vpnConfig;
          log.info(`Restoring VPN preference for "${tenantId}": ${vpnConfig}`);
        }
      } catch {}
    }
    try {
      slot.vpnSlot = await assignSlot(tenantId, vpnConfig);
      log.info(`VPN assigned for "${tenantId}": ${slot.vpnSlot.config} → socks5://${slot.vpnSlot.socksProxy}`);
      await new Promise(r => setTimeout(r, VPN_SETTLE_DELAY_MS));
    } catch (err: any) {
      if (vpnConfig && err.message && err.message.includes('Max')) {
        try {
          await evictOldestVpn(tenantId);
          slot.vpnSlot = await assignSlot(tenantId, vpnConfig);
          log.info(`VPN assigned (after eviction) for "${tenantId}": ${slot.vpnSlot.config} → socks5://${slot.vpnSlot.socksProxy}`);
          await new Promise(r => setTimeout(r, VPN_SETTLE_DELAY_MS));
        } catch (retryErr: any) {
          log.warn(`VPN assignment failed for "${tenantId}" after eviction: ${retryErr.message} — browser will use default tunnel`);
          slot.vpnSlot = null;
        }
      } else {
        log.warn(`VPN assignment failed for "${tenantId}": ${err.message} — browser will use default tunnel`);
        slot.vpnSlot = null;
      }
    }

    // Start display stack
    slot.xvfbProcess = spawnXvfb(ports.display);
    slot.xvfbProcess.on('exit', () => {
      if (!slot.stopped) log.info(`Xvfb :${ports.display} exited unexpectedly`);
    });

    await waitForDisplay(ports.display);

    slot.openboxProcess = spawnOpenbox(ports.display);
    slot.autocutselProcs = spawnAutocutsel(ports.display);
    slot.vncProcess = spawnVnc(ports.display, ports.vncPort, vncPassword);

    // Launch browser
    await launchSlotBrowser(slot);

    slot.starting = false;
    log.info(`Tenant "${tenantId}" ready`);
    return slot;
  } catch (err: any) {
    log.error(`Failed to create tenant "${tenantId}": ${err.message}`);
    await destroyTenantSlot(slot);
    tenants.delete(tenantId);
    throw err;
  }
}

function stopAndWait(handle: BrowserHandle | null, timeoutMs = 10000): Promise<void> {
  if (!handle) return Promise.resolve();
  return new Promise((resolve) => {
    const proc = handle.process;
    if (!proc || proc.killed || proc.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      resolve();
    }, timeoutMs);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    handle.stop();
  });
}

export async function destroyTenant(tenantId: string): Promise<void> {
  const slot = tenants.get(tenantId);
  if (!slot) return;
  tenants.delete(tenantId);
  await destroyTenantSlot(slot);
  log.info(`Destroyed tenant "${tenantId}"`);
}

export async function purgeTenant(tenantId: string): Promise<void> {
  await destroyTenant(tenantId);
  const dataDir = `${TENANT_DATA_BASE}/${tenantId}`;
  try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  const sessions = deleteTenantSessions(tenantId);
  deleteTenantVpnPref(tenantId);
  log.info(`Purged tenant "${tenantId}" (${sessions} session(s), data dir removed)`);
}

async function destroyTenantSlot(slot: TenantSlot): Promise<void> {
  slot.stopped = true;

  if (slot.browserHandle) {
    try { slot.browserHandle.stop(); } catch {}
    slot.browserHandle = null;
  }

  if (slot.vpnSlot) {
    try { await releaseSlot(slot.tenantId); } catch {}
    slot.vpnSlot = null;
  }

  if (slot.vncProcess && !slot.vncProcess.killed) {
    try { slot.vncProcess.kill('SIGTERM'); } catch {}
    slot.vncProcess = null;
  }

  if (slot.autocutselProcs) {
    for (const proc of slot.autocutselProcs) {
      if (!proc.killed) try { proc.kill('SIGTERM'); } catch {}
    }
    slot.autocutselProcs = null;
  }

  if (slot.openboxProcess && !slot.openboxProcess.killed) {
    try { slot.openboxProcess.kill('SIGTERM'); } catch {}
    slot.openboxProcess = null;
  }

  if (slot.xvfbProcess && !slot.xvfbProcess.killed) {
    try { slot.xvfbProcess.kill('SIGTERM'); } catch {}
    slot.xvfbProcess = null;
  }

  try { rmSync(`/tmp/.X${slot.display}-lock`, { force: true }); } catch {}
}

export function getTenant(tenantId: string): TenantSlot | undefined {
  return tenants.get(tenantId);
}

export function isTenantRunning(tenantId: string): boolean {
  const slot = tenants.get(tenantId);
  if (!slot || slot.stopped) return false;
  return !!slot.browserHandle?.process && !slot.browserHandle.process.killed;
}

export function touchTenant(tenantId: string): void {
  const slot = tenants.get(tenantId);
  if (slot) slot.lastAccess = Date.now();
}

export function getTenantsHealth(): TenantHealthInfo[] {
  const result: TenantHealthInfo[] = [];
  for (const [id, slot] of tenants) {
    result.push({
      tenantId: id,
      display: slot.display,
      cdpPort: slot.cdpPort,
      vncPort: slot.vncPort,
      running: !slot.stopped && !!slot.browserHandle?.process && !slot.browserHandle.process.killed,
      starting: slot.starting,
      lastAccess: slot.lastAccess,
      idleMinutes: Math.floor((Date.now() - slot.lastAccess) / 60000),
      vpn: slot.vpnSlot ? { config: slot.vpnSlot.config, socksProxy: slot.vpnSlot.socksProxy } : null,
    });
  }
  return result;
}

export function startCleanup(): void {
  stopCleanup();
  const ttlMs = TENANT_TTL_MINUTES * 60 * 1000;
  cleanupInterval = setInterval(async () => {
    const now = Date.now();
    for (const [id, slot] of tenants) {
      if (slot.starting) continue;
      if (now - slot.lastAccess > ttlMs) {
        log.info(`Tenant "${id}" idle for ${Math.floor((now - slot.lastAccess) / 60000)}min, destroying...`);
        await destroyTenant(id);
      }
    }
  }, 60000);
  log.info(`Idle cleanup started (TTL: ${TENANT_TTL_MINUTES}min)`);
}

export function stopCleanup(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}

export async function switchTenantVpn(tenantId: string, newConfig: string | null): Promise<VpnSwitchResult> {
  const slot = tenants.get(tenantId);
  if (!slot || slot.stopped) {
    throw new Error(`Tenant "${tenantId}" not found or not running`);
  }

  const oldConfig = slot.vpnSlot?.config || null;
  if (oldConfig === newConfig) {
    return { changed: false, hotSwap: false, vpn: oldConfig, socksProxy: slot.vpnSlot?.socksProxy || null };
  }

  log.info(`Switching VPN for "${tenantId}": ${oldConfig || 'none'} → ${newConfig || 'none'}`);

  // Path 1: Hot-swap
  if (slot.vpnSlot && newConfig) {
    try {
      await reconfigSlot(tenantId, newConfig);
    } catch (err: any) {
      log.warn(`Hot-swap failed for "${tenantId}": ${err.message}, falling back to full switch`);
      const newSlotInfo = await switchSlot(tenantId, newConfig);
      slot.vpnSlot = newSlotInfo;
      slot.vpnConfig = newConfig;
      saveTenantVpnPref(tenantId, newConfig);
      await stopAndWait(slot.browserHandle);
      slot.browserHandle = null;
      await launchSlotBrowser(slot, { settleDelay: true });
      return { changed: true, hotSwap: false, vpn: newConfig, socksProxy: newSlotInfo?.socksProxy || null };
    }

    slot.vpnConfig = newConfig;
    saveTenantVpnPref(tenantId, newConfig);
    log.info(`VPN hot-swapped for "${tenantId}": ${newConfig} (no browser restart)`);
    return { changed: true, hotSwap: true, vpn: newConfig, socksProxy: slot.vpnSlot.socksProxy };
  }

  // Path 2: First connect
  if (!slot.vpnSlot && newConfig) {
    let newSlotInfo;
    try {
      newSlotInfo = await assignSlot(tenantId, newConfig);
    } catch (err: any) {
      if (err.message && err.message.includes('Max')) {
        await evictOldestVpn(tenantId);
        newSlotInfo = await assignSlot(tenantId, newConfig);
      } else {
        throw err;
      }
    }

    slot.vpnSlot = newSlotInfo;
    slot.vpnConfig = newConfig;
    saveTenantVpnPref(tenantId, newConfig);
    await stopAndWait(slot.browserHandle);
    slot.browserHandle = null;
    await launchSlotBrowser(slot, { settleDelay: true });
    log.info(`VPN connected for "${tenantId}": ${newConfig} (browser restarted)`);
    return { changed: true, hotSwap: false, vpn: newConfig, socksProxy: newSlotInfo.socksProxy };
  }

  // Path 3: Disconnect
  if (slot.vpnSlot && !newConfig) {
    await releaseSlot(tenantId);
    slot.vpnSlot = null;
    slot.vpnConfig = null;
    deleteTenantVpnPref(tenantId);
    await stopAndWait(slot.browserHandle);
    slot.browserHandle = null;
    await launchSlotBrowser(slot, { settleDelay: true });
    log.info(`VPN disconnected for "${tenantId}" (browser restarted)`);
    return { changed: true, hotSwap: false, vpn: null, socksProxy: null };
  }

  return { changed: false, hotSwap: false, vpn: null, socksProxy: null };
}

async function evictOldestVpn(excludeTenantId: string): Promise<void> {
  let oldest: TenantSlot | null = null;
  let oldestAccess = Infinity;

  for (const [id, slot] of tenants) {
    if (id === excludeTenantId) continue;
    if (slot.stopped || slot.starting) continue;
    if (!slot.vpnSlot) continue;
    if (slot.lastAccess < oldestAccess) {
      oldestAccess = slot.lastAccess;
      oldest = slot;
    }
  }

  if (!oldest) {
    // Fallback: release an orphaned VPN slot (exists in wireguard but no tenant mapping)
    const released = await releaseOrphanedSlot();
    if (released) {
      log.info('Released orphaned VPN slot for eviction');
      return;
    }
    throw new Error('No VPN slot available for eviction');
  }

  log.info(`Evicting VPN from "${oldest.tenantId}" (idle ${Math.floor((Date.now() - oldest.lastAccess) / 60000)}min)`);

  await releaseSlot(oldest.tenantId);
  oldest.vpnSlot = null;
  oldest.vpnConfig = null;

  await stopAndWait(oldest.browserHandle);
  oldest.browserHandle = null;

  await launchSlotBrowser(oldest, { settleDelay: true });
}

export async function destroyAll(): Promise<void> {
  stopCleanup();
  const ids = [...tenants.keys()];
  for (const id of ids) {
    await destroyTenant(id);
  }
  log.info('All tenants destroyed');
}
