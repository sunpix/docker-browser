/**
 * Session Manager
 * Manages isolated BrowserContexts per tenant + session ID.
 * Each session gets its own cookies, localStorage, and pages.
 * Each tenant gets its own CDP connection to its dedicated browser.
 */

import { chromium } from 'playwright-core';
import WebSocket from 'ws';
import { getOrCreateTenant, getTenant, touchTenant } from './tenantBrowser.js';
import { applyToContext as applyCookieConsent } from './cookieConsent.js';
import { saveSessionState, loadSessionState, deleteSessionState, deleteExpiredSessions } from './sessionStore.js';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { config } from './config.js';
import type { SessionEntry, SessionListItem } from './types.js';
import { createLogger } from './logger.js';

const log = createLogger('Session');

const STEALTH_INIT_SCRIPT = `
(function() {
  const keys = Object.keys(document);
  for (const key of keys) {
    if (/^cdc_|^\\$cdc_|^\\$chrome_/.test(key)) {
      try { delete document[key]; } catch {}
    }
  }
})();
`;

const ntpInterceptors = new Map<string, WebSocket>();

async function setupNtpInterceptor(tenantId: string, cdpPort: number): Promise<void> {
  let wsUrl: string;
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
      signal: AbortSignal.timeout(5000),
    });
    const data: any = await res.json();
    wsUrl = data.webSocketDebuggerUrl;
  } catch (err: any) {
    log.warn(`[NTP:${tenantId}] Could not get CDP WebSocket URL: ${err.message}`);
    return;
  }

  const ws = new WebSocket(wsUrl);
  let msgId = 1;

  ws.on('open', () => {
    ws.send(JSON.stringify({
      id: msgId++,
      method: 'Target.setAutoAttach',
      params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    }));
    log.info(`[NTP:${tenantId}] Interceptor connected`);
  });

  ws.on('message', (raw: Buffer | string) => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.method !== 'Target.attachedToTarget') return;

    const { sessionId, targetInfo } = msg.params;
    const isNtp = targetInfo.type === 'page' &&
      (targetInfo.url === 'chrome://newtab/' || targetInfo.url === 'chrome://new-tab-page/');

    if (isNtp) {
      log.info(`[NTP:${tenantId}] Redirecting NTP → about:blank (target ${targetInfo.targetId})`);
      ws.send(JSON.stringify({ id: msgId++, sessionId, method: 'Page.navigate', params: { url: 'about:blank' } }));
    }
  });

  ws.on('error', (err: Error) => {
    log.warn(`[NTP:${tenantId}] WebSocket error: ${err.message}`);
  });

  ws.on('close', () => {
    log.info(`[NTP:${tenantId}] Interceptor disconnected`);
    ntpInterceptors.delete(tenantId);
  });

  ntpInterceptors.set(tenantId, ws);
}

async function cleanDefaultContextPages(tenantId: string, cdpPort?: number): Promise<void> {
  if (!cdpPort) {
    const slot = getTenant(tenantId);
    if (!slot) return;
    cdpPort = slot.cdpPort;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, {
      signal: AbortSignal.timeout(5000),
    });
    const targets: any[] = await res.json();
    const staleTargets = targets.filter(t =>
      t.type === 'page' && (!t.browserContextId || t.browserContextId === '')
    );
    if (staleTargets.length > 0) {
      log.info(`Closing ${staleTargets.length} stale default-context page(s) for tenant "${tenantId}"`);
      await Promise.all(staleTargets.map(t =>
        fetch(`http://127.0.0.1:${cdpPort}/json/close/${t.id}`, {
          signal: AbortSignal.timeout(3000),
        }).catch(() => {})
      ));
    }
  } catch {}
}

const sessions = new Map<string, SessionEntry>();
const tenantContexts = new Map<string, Set<string>>();
const tenantBrowsers = new Map<string, Browser>();
const connecting = new Map<string, boolean>();
const creatingSession = new Map<string, Promise<{ context: BrowserContext; sessionId: string }>>();

const PERSIST_TTL_DAYS = config.persistTtlDays;

let cleanupInterval: ReturnType<typeof setInterval> | null = null;

function internalKey(tenantId: string, sessionId: string): string {
  return `${tenantId}:${sessionId}`;
}

export function registerContext(tenantId: string, browserContextId: string): void {
  if (!browserContextId) return;
  let set = tenantContexts.get(tenantId);
  if (!set) {
    set = new Set();
    tenantContexts.set(tenantId, set);
  }
  set.add(browserContextId);
}

export function unregisterContext(tenantId: string, browserContextId: string): void {
  const set = tenantContexts.get(tenantId);
  if (set) {
    set.delete(browserContextId);
    if (set.size === 0) tenantContexts.delete(tenantId);
  }
}

export function getTenantContextIds(tenantId: string): Set<string> {
  return tenantContexts.get(tenantId) || new Set();
}

export function isTenantContext(tenantId: string, browserContextId: string): boolean {
  const set = tenantContexts.get(tenantId);
  return set ? set.has(browserContextId) : false;
}

export async function ensureConnection(tenantId: string, opts: { vpn?: string } = {}): Promise<Browser> {
  const existing = tenantBrowsers.get(tenantId);
  if (existing?.isConnected()) return existing;

  if (connecting.get(tenantId)) {
    const start = Date.now();
    while (connecting.get(tenantId) && Date.now() - start < 30000) {
      await new Promise(r => setTimeout(r, 200));
    }
    const browser = tenantBrowsers.get(tenantId);
    if (browser?.isConnected()) return browser;
    throw new Error(`Connection attempt for tenant "${tenantId}" timed out`);
  }

  connecting.set(tenantId, true);
  try {
    const slot = await getOrCreateTenant(tenantId, opts);

    log.info(`Connecting to tenant "${tenantId}" CDP on port ${slot.cdpPort}...`);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${slot.cdpPort}`, {
      timeout: 15000,
    });

    browser.on('disconnected', async () => {
      log.info(`CDP connection lost for tenant "${tenantId}", will reconnect on next request`);
      tenantBrowsers.delete(tenantId);
      const ws = ntpInterceptors.get(tenantId);
      if (ws) { try { ws.close(); } catch {} ntpInterceptors.delete(tenantId); }
      for (const [key, session] of sessions) {
        if (session.tenantId === tenantId) {
          try {
            const state = await session.context.storageState();
            saveSessionState(session.tenantId, session.id, state);
          } catch {}
          sessions.delete(key);
        }
      }
      tenantContexts.delete(tenantId);
    });

    await setupNtpInterceptor(tenantId, slot.cdpPort);
    await cleanDefaultContextPages(tenantId, slot.cdpPort);

    tenantBrowsers.set(tenantId, browser);
    log.info(`CDP connection established for tenant "${tenantId}"`);
    return browser;
  } catch (err: any) {
    tenantBrowsers.delete(tenantId);
    throw new Error(`Failed to connect to tenant "${tenantId}" CDP: ${err.message}`);
  } finally {
    connecting.delete(tenantId);
  }
}

function extractBrowserContextId(context: BrowserContext): string | null {
  try {
    return (context as any)._browserContextId
      || (context as any)._channel?._guid?.replace(/^browser-context-/, '')
      || (context as any)._initializer?.browserContextId
      || null;
  } catch {
    return null;
  }
}

export async function getOrCreateContext(tenantId: string, sessionId = 'default', opts: { vpn?: string } = {}): Promise<{ context: BrowserContext; sessionId: string }> {
  const key = internalKey(tenantId, sessionId);
  const existing = sessions.get(key);
  if (existing) {
    existing.lastAccess = Date.now();
    touchTenant(tenantId);
    try {
      existing.context.pages();
      return { context: existing.context, sessionId };
    } catch {
      if (existing.browserContextId) {
        unregisterContext(tenantId, existing.browserContextId);
      }
      sessions.delete(key);
    }
  }

  if (creatingSession.has(key)) {
    return creatingSession.get(key)!;
  }

  const promise = createContextInternal(tenantId, sessionId, key, opts);
  creatingSession.set(key, promise);
  try {
    return await promise;
  } finally {
    creatingSession.delete(key);
  }
}

async function createContextInternal(tenantId: string, sessionId: string, key: string, opts: { vpn?: string }): Promise<{ context: BrowserContext; sessionId: string }> {
  const browser = await ensureConnection(tenantId, opts);

  const savedState: any = loadSessionState(tenantId, sessionId);
  const contextOpts: any = { viewport: null };
  if (savedState) {
    contextOpts.storageState = { ...savedState, origins: [] };
    log.info(`Restoring persisted cookies for "${key}" (${savedState.cookies?.length || 0} cookies, skipped ${savedState.origins?.length || 0} origins)`);
  }

  const context = await browser.newContext(contextOpts);
  await context.addInitScript(STEALTH_INIT_SCRIPT);
  await applyCookieConsent(context);
  const browserContextId = extractBrowserContextId(context);

  const session: SessionEntry = {
    id: sessionId,
    tenantId,
    browserContextId,
    context,
    createdAt: Date.now(),
    lastAccess: Date.now(),
    lastSaved: 0,
  };
  sessions.set(key, session);

  if (browserContextId) {
    registerContext(tenantId, browserContextId);
  }

  const page = await context.newPage();
  await page.goto('about:blank').catch(() => {});
  await page.bringToFront();

  log.info(`Created session "${key}" (contextId: ${browserContextId || 'unknown'}, restored: ${!!savedState}, total: ${sessions.size})`);
  return { context, sessionId };
}

export async function getPage(tenantId: string, sessionId = 'default', opts: { vpn?: string } = {}): Promise<Page> {
  const { context } = await getOrCreateContext(tenantId, sessionId, opts);
  const pages = context.pages();
  return pages[pages.length - 1] || await context.newPage();
}

export async function focusSession(tenantId: string, sessionId: string): Promise<boolean> {
  try {
    const page = await getPage(tenantId, sessionId);
    await page.bringToFront();
    return true;
  } catch {}
  return false;
}

export async function destroySession(tenantId: string, sessionId: string, { purge = false } = {}): Promise<boolean> {
  const key = internalKey(tenantId, sessionId);
  const session = sessions.get(key);
  if (!session) return false;

  if (!purge) {
    try {
      const state = await session.context.storageState();
      saveSessionState(tenantId, sessionId, state);
    } catch {}
  } else {
    deleteSessionState(tenantId, sessionId);
  }

  sessions.delete(key);
  if (session.browserContextId) {
    unregisterContext(tenantId, session.browserContextId);
  }
  try {
    const pages = session.context.pages();
    await Promise.all(pages.map(p => p.close().catch(() => {})));
  } catch {}
  try {
    await session.context.close();
  } catch {}
  await cleanDefaultContextPages(tenantId);
  log.info(`Destroyed session "${key}" (purged: ${purge}, remaining: ${sessions.size})`);
  return true;
}

export function listSessions(tenantId: string): SessionListItem[] {
  const result: SessionListItem[] = [];
  for (const [, session] of sessions) {
    if (session.tenantId !== tenantId) continue;
    let pages: Array<{ url: string; title: string }> = [];
    try {
      pages = session.context.pages().map(p => ({
        url: p.url(),
        title: '',
      }));
    } catch {}
    result.push({
      id: session.id,
      pageCount: pages.length,
      pages,
      createdAt: session.createdAt,
      lastAccess: session.lastAccess,
    });
  }
  return result;
}

export function startCleanup(ttlMs?: number): void {
  const ttl = ttlMs || config.sessionTtlMinutes * 60 * 1000;
  stopCleanup();
  cleanupInterval = setInterval(async () => {
    const now = Date.now();

    for (const [key, session] of sessions) {
      if (session.lastAccess > session.lastSaved) {
        try {
          const state = await session.context.storageState();
          saveSessionState(session.tenantId, session.id, state);
          session.lastSaved = now;
        } catch (err: any) {
          log.warn(`Failed to save state for "${key}": ${err.message}`);
        }
      }
    }

    for (const [, session] of sessions) {
      if (now - session.lastAccess > ttl) {
        const key = internalKey(session.tenantId, session.id);
        log.info(`Expiring idle session "${key}"`);
        await destroySession(session.tenantId, session.id);
      }
    }

    const deleted = deleteExpiredSessions(PERSIST_TTL_DAYS);
    if (deleted > 0) {
      log.info(`[Store] Cleaned ${deleted} expired persisted session(s)`);
    }
  }, 60000);
  log.info(`Cleanup started (TTL: ${Math.round(ttl / 60000)}min, persist: ${PERSIST_TTL_DAYS}d)`);
}

export function stopCleanup(): void {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}

export async function disconnectAll(): Promise<void> {
  stopCleanup();
  for (const [key, session] of sessions) {
    try {
      const state = await session.context.storageState();
      saveSessionState(session.tenantId, session.id, state);
      log.info(`Saved state for "${key}" on shutdown`);
    } catch (err: any) {
      log.warn(`Failed to save state for "${key}" on shutdown: ${err.message}`);
    }
  }
  for (const [, session] of sessions) {
    try { await session.context.close(); } catch {}
  }
  sessions.clear();
  tenantContexts.clear();
  for (const [, browser] of tenantBrowsers) {
    try { browser.close(); } catch {}
  }
  tenantBrowsers.clear();
  connecting.clear();
  creatingSession.clear();
  log.info('All sessions disconnected');
}
