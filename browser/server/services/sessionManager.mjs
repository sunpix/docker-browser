/**
 * Session Manager
 * Manages isolated BrowserContexts per tenant + session ID.
 * Each session gets its own cookies, localStorage, and pages.
 * Each tenant gets its own CDP connection to its dedicated browser.
 */

import { chromium } from 'playwright-core';
import WebSocket from 'ws';
import { getOrCreateTenant, getTenant, touchTenant } from './tenantBrowser.mjs';
import { applyToContext as applyCookieConsent } from './cookieConsent.mjs';
import { saveSessionState, loadSessionState, deleteSessionState, deleteExpiredSessions } from './sessionStore.mjs';

/**
 * Stealth init script — injected into every new BrowserContext before any page JS.
 * Only includes patches that cannot be detected by fingerprinting tools.
 *
 * NOTE: chrome.runtime patching is intentionally NOT done here — CreepJS detects
 * any JS-level function patching (plain functions, Proxy-wrapped toString, etc.)
 * through side-channel analysis. A missing chrome.runtime is less suspicious
 * than a detected stealth patch. The proper fix would be a browser extension
 * that provides a real native chrome.runtime to page contexts.
 */
const STEALTH_INIT_SCRIPT = `
(function() {
  // Prevent CDP-injected properties from leaking on document
  const keys = Object.keys(document);
  for (const key of keys) {
    if (/^cdc_|^\\$cdc_|^\\$chrome_/.test(key)) {
      try { delete document[key]; } catch {}
    }
  }
})();
`;

/**
 * Per-tenant raw CDP WebSocket connections for NTP interception.
 * Playwright's CDPSession doesn't expose session multiplexing, so we
 * use a direct WebSocket to intercept new targets before they load.
 * @type {Map<string, WebSocket>}
 */
const ntpInterceptors = new Map();

/**
 * Set up a raw CDP WebSocket that intercepts chrome://newtab/ targets
 * and redirects them to about:blank before the NTP renderer can crash Brave.
 * Uses Target.setAutoAttach WITHOUT waitForDebuggerOnStart — targets are not
 * paused, so a dropped WebSocket can never permanently block new tabs.
 * The Brave managed policy (NewTabPageLocation: about:blank) handles NTP at
 * the engine level; this interceptor is a reactive safety net.
 * @param {string} tenantId
 * @param {number} cdpPort
 */
async function setupNtpInterceptor(tenantId, cdpPort) {
  // Get the browser's debugger WebSocket URL
  let wsUrl;
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json();
    wsUrl = data.webSocketDebuggerUrl;
  } catch (err) {
    console.warn(`[NTP:${tenantId}] Could not get CDP WebSocket URL:`, err.message);
    return;
  }

  const ws = new WebSocket(wsUrl);
  let msgId = 1;

  ws.on('open', () => {
    // Enable target discovery to receive targetCreated/targetDestroyed events
    ws.send(JSON.stringify({
      id: msgId++,
      method: 'Target.setDiscoverTargets',
      params: { discover: true },
    }));
    // Enable auto-attach WITHOUT pausing targets — if this WebSocket drops,
    // new tabs still open normally (they just won't get NTP redirection).
    ws.send(JSON.stringify({
      id: msgId++,
      method: 'Target.setAutoAttach',
      params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    }));
    console.log(`[NTP:${tenantId}] Interceptor connected`);
  });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    // Log all target lifecycle events for diagnostics
    if (msg.method === 'Target.targetCreated') {
      const info = msg.params?.targetInfo;
      if (info) {
        console.log(`[Target:${tenantId}] CREATED ${info.type} id=${info.targetId} url="${info.url}" opener=${info.openerId || 'none'} ctx=${info.browserContextId || 'default'}`);
      }
    } else if (msg.method === 'Target.targetDestroyed') {
      console.log(`[Target:${tenantId}] DESTROYED id=${msg.params?.targetId}`);
    } else if (msg.method === 'Target.targetInfoChanged') {
      const info = msg.params?.targetInfo;
      if (info?.type === 'page') {
        console.log(`[Target:${tenantId}] CHANGED ${info.type} id=${info.targetId} url="${info.url}" ctx=${info.browserContextId || 'default'}`);
      }
    } else if (msg.method === 'Target.targetCrashed') {
      console.log(`[Target:${tenantId}] CRASHED id=${msg.params?.targetId}`);
    }

    // Existing NTP interception logic (attachedToTarget)
    if (msg.method !== 'Target.attachedToTarget') return;

    const { sessionId, targetInfo } = msg.params;
    const isNtp = targetInfo.type === 'page' &&
      (targetInfo.url === 'chrome://newtab/' || targetInfo.url === 'chrome://new-tab-page/');

    if (isNtp) {
      console.log(`[NTP:${tenantId}] Redirecting NTP → about:blank (target ${targetInfo.targetId})`);
      // Navigate to about:blank using the flattened sessionId
      ws.send(JSON.stringify({ id: msgId++, sessionId, method: 'Page.navigate', params: { url: 'about:blank' } }));
    }
  });

  ws.on('error', (err) => {
    console.warn(`[NTP:${tenantId}] WebSocket error:`, err.message);
  });

  ws.on('close', () => {
    console.log(`[NTP:${tenantId}] Interceptor disconnected`);
    ntpInterceptors.delete(tenantId);
  });

  ntpInterceptors.set(tenantId, ws);
}

/**
 * Close all pages in the browser's default context (context 0) via raw CDP.
 * These are leftover tabs from Brave's profile/session restore or previous sessions.
 * Uses /json + /json/close/{id} for instant closure (no visual flash).
 * @param {string} tenantId
 * @param {number} [cdpPort] — if omitted, resolved via getTenant()
 */
async function cleanDefaultContextPages(tenantId, cdpPort) {
  if (!cdpPort) {
    const slot = getTenant(tenantId);
    if (!slot) return;
    cdpPort = slot.cdpPort;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, {
      signal: AbortSignal.timeout(5000),
    });
    const targets = await res.json();
    const staleTargets = targets.filter(t =>
      t.type === 'page' && (!t.browserContextId || t.browserContextId === '')
    );
    if (staleTargets.length > 0) {
      console.log(`[Session] Closing ${staleTargets.length} stale default-context page(s) for tenant "${tenantId}":`);
      for (const t of staleTargets) {
        console.log(`[Session]   → id=${t.id} url="${t.url}" type=${t.type}`);
      }
      await Promise.all(staleTargets.map(t =>
        fetch(`http://127.0.0.1:${cdpPort}/json/close/${t.id}`, {
          signal: AbortSignal.timeout(3000),
        }).catch(() => {})
      ));
    }
  } catch {}
}

/**
 * Sessions map key: `${tenantId}:${sessionId}`
 * @type {Map<string, { id: string, tenantId: string, browserContextId: string | null, context: import('playwright-core').BrowserContext, createdAt: number, lastAccess: number }>}
 */
const sessions = new Map();

/**
 * Tracks which browserContextIds belong to which tenant.
 * @type {Map<string, Set<string>>}
 */
const tenantContexts = new Map();

/**
 * Per-tenant persistent Playwright CDP connections.
 * @type {Map<string, import('playwright-core').Browser>}
 */
const tenantBrowsers = new Map();

/**
 * Per-tenant connection locks to prevent concurrent connectOverCDP calls.
 * @type {Map<string, boolean>}
 */
const connecting = new Map();

/**
 * Per-session creation locks to prevent duplicate BrowserContext creation.
 * Key: `${tenantId}:${sessionId}`, Value: in-flight creation promise.
 * @type {Map<string, Promise<{ context: import('playwright-core').BrowserContext, sessionId: string }>>}
 */
const creatingSession = new Map();

const PERSIST_TTL_DAYS = parseInt(process.env.PERSIST_TTL_DAYS) || 7;

let cleanupInterval = null;

function internalKey(tenantId, sessionId) {
  return `${tenantId}:${sessionId}`;
}

/**
 * Register a browserContextId for a tenant.
 * @param {string} tenantId
 * @param {string} browserContextId
 */
export function registerContext(tenantId, browserContextId) {
  if (!browserContextId) return;
  let set = tenantContexts.get(tenantId);
  if (!set) {
    set = new Set();
    tenantContexts.set(tenantId, set);
  }
  set.add(browserContextId);
}

/**
 * Unregister a browserContextId for a tenant.
 * @param {string} tenantId
 * @param {string} browserContextId
 */
export function unregisterContext(tenantId, browserContextId) {
  const set = tenantContexts.get(tenantId);
  if (set) {
    set.delete(browserContextId);
    if (set.size === 0) tenantContexts.delete(tenantId);
  }
}

/**
 * Get all browserContextIds for a tenant.
 * @param {string} tenantId
 * @returns {Set<string>}
 */
export function getTenantContextIds(tenantId) {
  return tenantContexts.get(tenantId) || new Set();
}

/**
 * Check if a browserContextId belongs to a tenant.
 * @param {string} tenantId
 * @param {string} browserContextId
 * @returns {boolean}
 */
export function isTenantContext(tenantId, browserContextId) {
  const set = tenantContexts.get(tenantId);
  return set ? set.has(browserContextId) : false;
}

/**
 * Get or establish the persistent Playwright CDP connection for a specific tenant.
 * Each tenant has its own browser process and CDP connection.
 * @param {string} tenantId
 * @param {{ vpn?: string }} [opts]
 */
export async function ensureConnection(tenantId, opts = {}) {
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
    // This triggers browser creation if tenant doesn't exist yet
    const slot = await getOrCreateTenant(tenantId, opts);

    console.log(`[Session] Connecting to tenant "${tenantId}" CDP on port ${slot.cdpPort}...`);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${slot.cdpPort}`, {
      timeout: 15000,
    });

    browser.on('disconnected', async () => {
      console.log(`[Session] CDP connection lost for tenant "${tenantId}", will reconnect on next request`);
      tenantBrowsers.delete(tenantId);
      // Close NTP interceptor WebSocket
      const ws = ntpInterceptors.get(tenantId);
      if (ws) { try { ws.close(); } catch {} ntpInterceptors.delete(tenantId); }
      // Save and clear this tenant's sessions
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

    // Set up raw CDP interceptor to catch chrome://newtab/ before it crashes Brave.
    // Must use raw WebSocket because Playwright's CDPSession doesn't support session routing.
    await setupNtpInterceptor(tenantId, slot.cdpPort);

    // Close stale pages in the browser's default context (context 0) — these are
    // leftover tabs from Brave's profile/session restore that aren't managed by us.
    await cleanDefaultContextPages(tenantId, slot.cdpPort);

    tenantBrowsers.set(tenantId, browser);
    console.log(`[Session] CDP connection established for tenant "${tenantId}"`);
    return browser;
  } catch (err) {
    tenantBrowsers.delete(tenantId);
    throw new Error(`Failed to connect to tenant "${tenantId}" CDP: ${err.message}`);
  } finally {
    connecting.delete(tenantId);
  }
}

/**
 * Extract the internal browserContextId from a Playwright BrowserContext.
 * Uses Playwright's internal _browserContextId property.
 * @param {import('playwright-core').BrowserContext} context
 * @returns {string | null}
 */
function extractBrowserContextId(context) {
  // Playwright stores this internally — access via _channel or _initializer
  try {
    return context._browserContextId
      || context._channel?._guid?.replace(/^browser-context-/, '')
      || context._initializer?.browserContextId
      || null;
  } catch {
    return null;
  }
}

/**
 * Get or create an isolated BrowserContext for the given tenant + session.
 * Always creates a fresh BrowserContext (never reuses the browser's built-in one).
 * Uses a per-session lock to prevent concurrent requests from creating duplicates.
 * @param {string} tenantId - Tenant identifier
 * @param {string} [sessionId='default'] - Session identifier
 * @returns {Promise<{ context: import('playwright-core').BrowserContext, sessionId: string }>}
 */
export async function getOrCreateContext(tenantId, sessionId = 'default', opts = {}) {
  const key = internalKey(tenantId, sessionId);
  const existing = sessions.get(key);
  if (existing) {
    existing.lastAccess = Date.now();
    touchTenant(tenantId);
    // Verify context is still valid
    try {
      existing.context.pages();
      return { context: existing.context, sessionId };
    } catch {
      // Context is stale, remove and recreate
      if (existing.browserContextId) {
        unregisterContext(tenantId, existing.browserContextId);
      }
      sessions.delete(key);
    }
  }

  // Deduplicate concurrent session creation for the same tenant+session
  if (creatingSession.has(key)) {
    return creatingSession.get(key);
  }

  const promise = createContextInternal(tenantId, sessionId, key, opts);
  creatingSession.set(key, promise);
  try {
    return await promise;
  } finally {
    creatingSession.delete(key);
  }
}

/**
 * Internal: create a new BrowserContext (called under the creatingSession lock).
 * @param {string} tenantId
 * @param {string} sessionId
 * @param {string} key - internal key (tenantId:sessionId)
 * @param {object} opts
 */
async function createContextInternal(tenantId, sessionId, key, opts) {
  const browser = await ensureConnection(tenantId, opts);

  // Try to restore persisted storage state (cookies only — origins/localStorage
  // is stripped because Playwright restores it by navigating a temporary page to
  // each origin, which causes visible flashing of previously visited sites)
  const savedState = loadSessionState(tenantId, sessionId);
  const contextOpts = { viewport: null };
  if (savedState) {
    contextOpts.storageState = { ...savedState, origins: [] };
    console.log(`[Session] Restoring persisted cookies for "${key}" (${savedState.cookies?.length || 0} cookies, skipped ${savedState.origins?.length || 0} origins)`);
  }

  const context = await browser.newContext(contextOpts);
  await context.addInitScript(STEALTH_INIT_SCRIPT);
  await applyCookieConsent(context);
  const browserContextId = extractBrowserContextId(context);

  // Log page lifecycle within this context for diagnostics
  context.on('page', (page) => {
    console.log(`[Context:${tenantId}:${sessionId}] Page opened: ${page.url()}`);
    page.on('close', () => {
      console.log(`[Context:${tenantId}:${sessionId}] Page closed: ${page.url()}`);
    });
  });

  const session = {
    id: sessionId,
    tenantId,
    browserContextId,
    context,
    createdAt: Date.now(),
    lastAccess: Date.now(),
    lastSaved: 0,
  };
  sessions.set(key, session);

  // Register context for CDP filtering
  if (browserContextId) {
    registerContext(tenantId, browserContextId);
  }

  // Open an initial page and bring it to front so it's visible in VNC.
  // Explicitly navigate to about:blank BEFORE bringToFront to prevent
  // chrome://newtab from briefly flashing with top-site thumbnails.
  // The NTP interceptor catches it async via WebSocket, but that's too slow
  // to prevent the visual flash — Brave renders cached top-sites without JS.
  const page = await context.newPage();
  await page.goto('about:blank').catch(() => {});
  await page.bringToFront();

  console.log(`[Session] Created session "${key}" (contextId: ${browserContextId || 'unknown'}, restored: ${!!savedState}, total: ${sessions.size})`);
  return { context, sessionId };
}

/**
 * Get the active page for a tenant's session (last page, or create one).
 * @param {string} tenantId
 * @param {string} [sessionId='default']
 * @returns {Promise<import('playwright-core').Page>}
 */
export async function getPage(tenantId, sessionId = 'default', opts = {}) {
  const { context } = await getOrCreateContext(tenantId, sessionId, opts);
  const pages = context.pages();
  return pages[pages.length - 1] || await context.newPage();
}

/**
 * Bring a session's active page to front (for VNC visibility).
 * Creates context/page if session doesn't exist yet.
 * @param {string} tenantId
 * @param {string} sessionId
 * @returns {Promise<boolean>}
 */
export async function focusSession(tenantId, sessionId) {
  try {
    const page = await getPage(tenantId, sessionId);
    await page.bringToFront();
    return true;
  } catch {}
  return false;
}

/**
 * Destroy a session — close all pages and context. Validates tenant ownership.
 * By default, persisted state is kept so the session can be restored later.
 * Pass purge=true to also delete the persisted storage state.
 * @param {string} tenantId
 * @param {string} sessionId
 * @param {{ purge?: boolean }} [opts]
 * @returns {Promise<boolean>}
 */
export async function destroySession(tenantId, sessionId, { purge = false } = {}) {
  const key = internalKey(tenantId, sessionId);
  const session = sessions.get(key);
  if (!session) return false;

  // Save state before closing (unless purging)
  if (!purge) {
    try {
      const state = await session.context.storageState();
      saveSessionState(tenantId, sessionId, state);
    } catch {}
  } else {
    deleteSessionState(tenantId, sessionId);
  }

  sessions.delete(key);
  // Unregister context from tenant tracking
  if (session.browserContextId) {
    unregisterContext(tenantId, session.browserContextId);
  }
  // Close all pages in the context before closing it to avoid visual flashing
  try {
    const pages = session.context.pages();
    await Promise.all(pages.map(p => p.close().catch(() => {})));
  } catch {}
  try {
    await session.context.close();
  } catch {}
  // Clean up any pages that leaked into the default context (context 0)
  // so they don't flash in VNC when the frontend auto-recreates the session
  await cleanDefaultContextPages(tenantId);
  console.log(`[Session] Destroyed session "${key}" (purged: ${purge}, remaining: ${sessions.size})`);
  return true;
}

/**
 * List active sessions for a specific tenant.
 * @param {string} tenantId
 * @returns {Array<{ id: string, pageCount: number, pages: Array<{ url: string, title: string }>, createdAt: number, lastAccess: number }>}
 */
export function listSessions(tenantId) {
  const result = [];
  for (const [key, session] of sessions) {
    if (session.tenantId !== tenantId) continue;
    let pages = [];
    try {
      pages = session.context.pages().map(p => ({
        url: p.url(),
        title: '', // title() is async; we keep it sync here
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

/**
 * Start periodic cleanup of idle sessions.
 * Also periodically saves active session state and cleans expired persisted sessions.
 * @param {number} [ttlMs] - TTL in ms (default from SESSION_TTL_MINUTES env, or 30 min)
 */
export function startCleanup(ttlMs) {
  const ttl = ttlMs || (parseInt(process.env.SESSION_TTL_MINUTES) || 30) * 60 * 1000;
  stopCleanup();
  cleanupInterval = setInterval(async () => {
    const now = Date.now();

    // Save state for active sessions that have been accessed since last save
    for (const [key, session] of sessions) {
      if (session.lastAccess > session.lastSaved) {
        try {
          const state = await session.context.storageState();
          saveSessionState(session.tenantId, session.id, state);
          session.lastSaved = now;
        } catch (err) {
          console.warn(`[Session] Failed to save state for "${key}":`, err.message);
        }
      }
    }

    // Expire idle sessions (state is saved above, destroySession also saves)
    for (const [key, session] of sessions) {
      if (now - session.lastAccess > ttl) {
        console.log(`[Session] Expiring idle session "${key}"`);
        await destroySession(session.tenantId, session.id);
      }
    }

    // Clean expired persisted sessions
    const deleted = deleteExpiredSessions(PERSIST_TTL_DAYS);
    if (deleted > 0) {
      console.log(`[SessionStore] Cleaned ${deleted} expired persisted session(s)`);
    }
  }, 60000);
  console.log(`[Session] Cleanup started (TTL: ${Math.round(ttl / 60000)}min, persist: ${PERSIST_TTL_DAYS}d)`);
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
 * Close all sessions and persistent browser connections (shutdown).
 * Saves all active session states before closing.
 */
export async function disconnectAll() {
  stopCleanup();
  // Save all session states before closing
  for (const [key, session] of sessions) {
    try {
      const state = await session.context.storageState();
      saveSessionState(session.tenantId, session.id, state);
      console.log(`[Session] Saved state for "${key}" on shutdown`);
    } catch (err) {
      console.warn(`[Session] Failed to save state for "${key}" on shutdown:`, err.message);
    }
  }
  for (const [key, session] of sessions) {
    try { await session.context.close(); } catch {}
  }
  sessions.clear();
  tenantContexts.clear();
  for (const [id, browser] of tenantBrowsers) {
    try { browser.close(); } catch {}
  }
  tenantBrowsers.clear();
  connecting.clear();
  creatingSession.clear();
  console.log('[Session] All sessions disconnected');
}
