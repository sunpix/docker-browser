/**
 * Key Store
 * SQLite-based API key management with in-memory caching.
 * Provides multi-tenant API key CRUD and fast key resolution.
 */

import Database from 'better-sqlite3';
import { randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import { dirname } from 'path';

const DB_PATH = '/home/user/.config/frontbrowser/keys.db';

/** @type {import('better-sqlite3').Database} */
let db = null;

/** @type {Map<string, string>} rawKey → tenantId */
let cache = new Map();

/**
 * Open the database, create the table, and seed from API_KEY env var if empty.
 */
export function initKeyStore() {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      key TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      active INTEGER DEFAULT 1
    )
  `);

  rebuildCache();

  if (cache.size === 0) {
    console.log('[KeyStore] No API keys found. Create keys via the /admin page.');
  }
  console.log(`[KeyStore] Initialized (${cache.size} active key(s))`);
}

/**
 * Resolve an API key to its tenant ID.
 * @param {string} rawKey
 * @returns {{ valid: boolean, tenantId: string | null }}
 */
export function resolveKey(rawKey) {
  if (!rawKey) return { valid: false, tenantId: null };
  const tenantId = cache.get(rawKey);
  if (tenantId) return { valid: true, tenantId };
  return { valid: false, tenantId: null };
}

/**
 * Get key info (label, prefix) by raw key.
 * @param {string} rawKey
 * @returns {{ label: string, keyPrefix: string } | null}
 */
export function getKeyInfo(rawKey) {
  if (!rawKey || !db) return null;
  const row = db.prepare('SELECT label, key FROM api_keys WHERE key = ? AND active = 1').get(rawKey);
  if (!row) return null;
  return { label: row.label, keyPrefix: row.key.slice(0, 8) + '...' };
}

/**
 * Create a new API key.
 * @param {string} label - Human-readable name
 * @returns {{ id: string, key: string, label: string, created_at: number }}
 */
export function createKey(label) {
  const id = generateId();
  const key = 'fb_' + randomBytes(24).toString('base64url');
  const created_at = Date.now();
  db.prepare('INSERT INTO api_keys (id, key, label, created_at, active) VALUES (?, ?, ?, ?, 1)')
    .run(id, key, label, created_at);
  rebuildCache();
  console.log(`[KeyStore] Created key "${label}" (${id})`);
  return { id, key, label, created_at };
}

/**
 * List all keys (active and revoked). Key value is masked to first 8 chars.
 * @returns {Array<{ id: string, label: string, keyPrefix: string, created_at: number, active: boolean }>}
 */
export function listKeys() {
  const rows = db.prepare('SELECT id, key, label, created_at, active FROM api_keys ORDER BY created_at').all();
  return rows.map(row => ({
    id: row.id,
    key: row.key,
    label: row.label,
    keyPrefix: row.key.slice(0, 8) + '...',
    created_at: row.created_at,
    active: !!row.active,
  }));
}

/**
 * Revoke a key (sets active = 0).
 * @param {string} id
 * @returns {boolean}
 */
export function revokeKey(id) {
  const result = db.prepare('UPDATE api_keys SET active = 0 WHERE id = ?').run(id);
  if (result.changes > 0) {
    rebuildCache();
    console.log(`[KeyStore] Revoked key ${id}`);
    return true;
  }
  return false;
}

/**
 * Permanently delete a key.
 * @param {string} id
 * @returns {boolean}
 */
export function deleteKey(id) {
  const result = db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  if (result.changes > 0) {
    rebuildCache();
    console.log(`[KeyStore] Deleted key ${id}`);
    return true;
  }
  return false;
}

/**
 * Rebuild the in-memory cache from the database.
 */
function rebuildCache() {
  const rows = db.prepare('SELECT key, id FROM api_keys WHERE active = 1').all();
  cache = new Map(rows.map(r => [r.key, r.id]));
}

/**
 * Generate a short random ID.
 */
function generateId() {
  return randomBytes(8).toString('base64url');
}
