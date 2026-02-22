/**
 * Session Store
 * SQLite-based persistence for session storage state (cookies + localStorage).
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { config } from './config.js';

const DB_PATH = config.dbPath;

let db: Database.Database | null = null;

export function initSessionStore(dbPath?: string): void {
  const path = dbPath || DB_PATH;
  mkdirSync(dirname(path), { recursive: true });
  db = new Database(path);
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

  const count = (db.prepare('SELECT COUNT(*) as n FROM sessions').get() as { n: number }).n;
  console.log(`[SessionStore] Initialized (${count} persisted session(s))`);
}

export function saveSessionState(tenantId: string, sessionId: string, storageState: object): void {
  const json = JSON.stringify(storageState);
  db!.prepare(`
    INSERT INTO sessions (tenant_id, session_id, storage_state, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(tenant_id, session_id) DO UPDATE SET
      storage_state = excluded.storage_state,
      updated_at = excluded.updated_at
  `).run(tenantId, sessionId, json, Date.now());
}

export function loadSessionState(tenantId: string, sessionId: string): object | null {
  const row = db!.prepare(
    'SELECT storage_state FROM sessions WHERE tenant_id = ? AND session_id = ?'
  ).get(tenantId, sessionId) as { storage_state: string } | undefined;
  if (!row?.storage_state) return null;
  try {
    return JSON.parse(row.storage_state);
  } catch {
    return null;
  }
}

export function deleteSessionState(tenantId: string, sessionId: string): void {
  db!.prepare('DELETE FROM sessions WHERE tenant_id = ? AND session_id = ?')
    .run(tenantId, sessionId);
}

export function deleteExpiredSessions(maxAgeDays: number): number {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const result = db!.prepare('DELETE FROM sessions WHERE updated_at < ?').run(cutoff);
  return result.changes;
}

export function listPersistedSessions(tenantId: string): Array<{ sessionId: string; updatedAt: number }> {
  return db!.prepare(
    'SELECT session_id as sessionId, updated_at as updatedAt FROM sessions WHERE tenant_id = ?'
  ).all(tenantId) as Array<{ sessionId: string; updatedAt: number }>;
}

export function saveTenantVpnPref(tenantId: string, vpnConfig: string): void {
  db!.prepare(`
    INSERT INTO tenant_vpn_prefs (tenant_id, vpn_config, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET
      vpn_config = excluded.vpn_config,
      updated_at = excluded.updated_at
  `).run(tenantId, vpnConfig, Date.now());
}

export function loadTenantVpnPref(tenantId: string): string | null {
  const row = db!.prepare(
    'SELECT vpn_config FROM tenant_vpn_prefs WHERE tenant_id = ?'
  ).get(tenantId) as { vpn_config: string } | undefined;
  return row?.vpn_config || null;
}

export function deleteTenantSessions(tenantId: string): number {
  const result = db!.prepare('DELETE FROM sessions WHERE tenant_id = ?').run(tenantId);
  return result.changes;
}

export function deleteTenantVpnPref(tenantId: string): void {
  db!.prepare('DELETE FROM tenant_vpn_prefs WHERE tenant_id = ?').run(tenantId);
}
