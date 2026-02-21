/**
 * Session Manager
 * Manages isolated BrowserContexts per tenant + session ID.
 * Each session gets its own cookies, localStorage, and pages.
 * Sessions are namespaced by tenantId for multi-tenant isolation.
 */

import { chromium } from 'playwright-core';
import { getCdpPort } from './browserLauncher.mjs';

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

let persistentBrowser = null;
let connecting = false;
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
 * Get or establish the persistent Playwright CDP connection.
 * Shared across all sessions — one connectOverCDP, multiple newContext() calls.
 */
export async function ensureConnection() {
  if (persistentBrowser?.isConnected()) return persistentBrowser;

  if (connecting) {
    const start = Date.now();
    while (connecting && Date.now() - start < 15000) {
      await new Promise(r => setTimeout(r, 100));
    }
    if (persistentBrowser?.isConnected()) return persistentBrowser;
    throw new Error('Connection attempt timed out');
  }

  connecting = true;
  try {
    console.log('[Session] Establishing persistent CDP connection...');
    persistentBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${getCdpPort()}`, {
      timeout: 10000,
    });
    persistentBrowser.on('disconnected', () => {
      console.log('[Session] CDP connection lost, will reconnect on next request');
      persistentBrowser = null;
      // Clear all sessions and tenant context tracking since their contexts are now invalid
      sessions.clear();
      tenantContexts.clear();
    });
    console.log('[Session] CDP connection established');
    return persistentBrowser;
  } catch (err) {
    persistentBrowser = null;
    throw new Error(`Failed to connect to browser CDP: ${err.message}`);
  } finally {
    connecting = false;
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
 * @param {string} tenantId - Tenant identifier
 * @param {string} [sessionId='default'] - Session identifier
 * @returns {Promise<{ context: import('playwright-core').BrowserContext, sessionId: string }>}
 */
export async function getOrCreateContext(tenantId, sessionId = 'default') {
  const key = internalKey(tenantId, sessionId);
  const existing = sessions.get(key);
  if (existing) {
    existing.lastAccess = Date.now();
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

  const browser = await ensureConnection();

  // Always create a new isolated context for tenant isolation
  // viewport: null disables Playwright's viewport emulation so pages use the full browser window
  const context = await browser.newContext({ viewport: null });
  const browserContextId = extractBrowserContextId(context);

  const session = {
    id: sessionId,
    tenantId,
    browserContextId,
    context,
    createdAt: Date.now(),
    lastAccess: Date.now(),
  };
  sessions.set(key, session);

  // Register context for CDP filtering
  if (browserContextId) {
    registerContext(tenantId, browserContextId);
  }

  // Open an initial page and bring it to front so it's visible in VNC
  const page = await context.newPage();
  await page.bringToFront();

  console.log(`[Session] Created session "${key}" (contextId: ${browserContextId || 'unknown'}, total: ${sessions.size})`);
  return { context, sessionId };
}

/**
 * Get the active page for a tenant's session (last page, or create one).
 * @param {string} tenantId
 * @param {string} [sessionId='default']
 * @returns {Promise<import('playwright-core').Page>}
 */
export async function getPage(tenantId, sessionId = 'default') {
  const { context } = await getOrCreateContext(tenantId, sessionId);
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
 * @param {string} tenantId
 * @param {string} sessionId
 * @returns {Promise<boolean>}
 */
export async function destroySession(tenantId, sessionId) {
  if (sessionId === 'default') return false;
  const key = internalKey(tenantId, sessionId);
  const session = sessions.get(key);
  if (!session) return false;
  sessions.delete(key);
  // Unregister context from tenant tracking
  if (session.browserContextId) {
    unregisterContext(tenantId, session.browserContextId);
  }
  try {
    await session.context.close();
  } catch {}
  console.log(`[Session] Destroyed session "${key}" (remaining: ${sessions.size})`);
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
 * @param {number} [ttlMs] - TTL in ms (default from SESSION_TTL_MINUTES env, or 30 min)
 */
export function startCleanup(ttlMs) {
  const ttl = ttlMs || (parseInt(process.env.SESSION_TTL_MINUTES) || 30) * 60 * 1000;
  stopCleanup();
  cleanupInterval = setInterval(async () => {
    const now = Date.now();
    for (const [key, session] of sessions) {
      if (session.id === 'default') continue;
      if (now - session.lastAccess > ttl) {
        console.log(`[Session] Expiring idle session "${key}"`);
        await destroySession(session.tenantId, session.id);
      }
    }
  }, 60000);
  console.log(`[Session] Cleanup started (TTL: ${Math.round(ttl / 60000)}min)`);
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
 * Close all sessions and the persistent browser connection (shutdown).
 */
export async function disconnectAll() {
  stopCleanup();
  for (const [key, session] of sessions) {
    if (session.id === 'default') continue;
    try { await session.context.close(); } catch {}
  }
  sessions.clear();
  tenantContexts.clear();
  if (persistentBrowser) {
    try { persistentBrowser.close(); } catch {}
    persistentBrowser = null;
  }
  console.log('[Session] All sessions disconnected');
}
