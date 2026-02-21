/**
 * Session Store
 * SQLite-based persistence for session storage state (cookies + localStorage).
 * Allows sessions to survive container restarts.
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { dirname } from 'path';

const DB_PATH = '/home/user/.config/frontbrowser/keys.db';

/** @type {import('better-sqlite3').Database} */
let db = null;

/**
 * Initialize the sessions table (reuses the same DB as keyStore).
 */
export function initSessionStore() {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      storage_state TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_id, session_id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_vpn_prefs (
      tenant_id TEXT PRIMARY KEY,
      vpn_config TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  const count = db.prepare('SELECT COUNT(*) as n FROM sessions').get().n;
  console.log(`[SessionStore] Initialized (${count} persisted session(s))`);
}

/**
 * Save (upsert) session storage state.
 * @param {string} tenantId
 * @param {string} sessionId
 * @param {object} storageState - Object from context.storageState()
 */
export function saveSessionState(tenantId, sessionId, storageState) {
  const json = JSON.stringify(storageState);
  db.prepare(`
    INSERT INTO sessions (tenant_id, session_id, storage_state, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(tenant_id, session_id) DO UPDATE SET
      storage_state = excluded.storage_state,
      updated_at = excluded.updated_at
  `).run(tenantId, sessionId, json, Date.now());
}

/**
 * Load persisted session storage state.
 * @param {string} tenantId
 * @param {string} sessionId
 * @returns {object | null} Parsed storageState or null if not found
 */
export function loadSessionState(tenantId, sessionId) {
  const row = db.prepare(
    'SELECT storage_state FROM sessions WHERE tenant_id = ? AND session_id = ?'
  ).get(tenantId, sessionId);
  if (!row?.storage_state) return null;
  try {
    return JSON.parse(row.storage_state);
  } catch {
    return null;
  }
}

/**
 * Delete a persisted session.
 * @param {string} tenantId
 * @param {string} sessionId
 */
export function deleteSessionState(tenantId, sessionId) {
  db.prepare('DELETE FROM sessions WHERE tenant_id = ? AND session_id = ?')
    .run(tenantId, sessionId);
}

/**
 * Delete persisted sessions older than maxAgeDays.
 * @param {number} maxAgeDays
 * @returns {number} Number of deleted rows
 */
export function deleteExpiredSessions(maxAgeDays) {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const result = db.prepare('DELETE FROM sessions WHERE updated_at < ?').run(cutoff);
  return result.changes;
}

/**
 * List persisted session IDs for a tenant.
 * @param {string} tenantId
 * @returns {Array<{ sessionId: string, updatedAt: number }>}
 */
export function listPersistedSessions(tenantId) {
  return db.prepare(
    'SELECT session_id as sessionId, updated_at as updatedAt FROM sessions WHERE tenant_id = ?'
  ).all(tenantId);
}

/**
 * Save (upsert) a tenant's VPN preference.
 * @param {string} tenantId
 * @param {string} vpnConfig
 */
export function saveTenantVpnPref(tenantId, vpnConfig) {
  db.prepare(`
    INSERT INTO tenant_vpn_prefs (tenant_id, vpn_config, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET
      vpn_config = excluded.vpn_config,
      updated_at = excluded.updated_at
  `).run(tenantId, vpnConfig, Date.now());
}

/**
 * Load a tenant's saved VPN preference.
 * @param {string} tenantId
 * @returns {string | null}
 */
export function loadTenantVpnPref(tenantId) {
  const row = db.prepare(
    'SELECT vpn_config FROM tenant_vpn_prefs WHERE tenant_id = ?'
  ).get(tenantId);
  return row?.vpn_config || null;
}

/**
 * Delete all persisted sessions for a tenant.
 * @param {string} tenantId
 * @returns {number} Number of deleted rows
 */
export function deleteTenantSessions(tenantId) {
  const result = db.prepare('DELETE FROM sessions WHERE tenant_id = ?').run(tenantId);
  return result.changes;
}

/**
 * Delete a tenant's VPN preference.
 * @param {string} tenantId
 */
export function deleteTenantVpnPref(tenantId) {
  db.prepare('DELETE FROM tenant_vpn_prefs WHERE tenant_id = ?').run(tenantId);
}
