/**
 * Key Store
 * SQLite-based API key management with in-memory caching.
 */

import Database from 'better-sqlite3';
import { randomBytes } from 'crypto';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { KeyCreateResult, KeyListItem, KeyResolution, KeyInfo } from './types.js';

const log = createLogger('KeyStore');
const DB_PATH = config.dbPath;

let db: Database.Database | null = null;
let cache = new Map<string, string>();

export function initKeyStore(dbPath?: string): void {
  const path = dbPath || DB_PATH;
  mkdirSync(dirname(path), { recursive: true });
  db = new Database(path);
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
    log.info('No API keys found. Create keys via the /admin page.');
  }
  log.info(`Initialized (${cache.size} active key(s))`);
}

export function resolveKey(rawKey: string | undefined | null): KeyResolution {
  if (!rawKey) return { valid: false, tenantId: null };
  const tenantId = cache.get(rawKey);
  if (tenantId) return { valid: true, tenantId };
  return { valid: false, tenantId: null };
}

export function getKeyInfo(rawKey: string | undefined | null): KeyInfo | null {
  if (!rawKey || !db) return null;
  const row = db.prepare('SELECT label, key FROM api_keys WHERE key = ? AND active = 1').get(rawKey) as { label: string; key: string } | undefined;
  if (!row) return null;
  return { label: row.label, keyPrefix: row.key.slice(0, 8) + '...' };
}

export function createKey(label: string): KeyCreateResult {
  const id = generateId();
  const key = 'fb_' + randomBytes(24).toString('base64url');
  const created_at = Date.now();
  db!.prepare('INSERT INTO api_keys (id, key, label, created_at, active) VALUES (?, ?, ?, ?, 1)')
    .run(id, key, label, created_at);
  rebuildCache();
  log.info(`Created key "${label}" (${id})`);
  return { id, key, label, created_at };
}

export function listKeys(): KeyListItem[] {
  const rows = db!.prepare('SELECT id, key, label, created_at, active FROM api_keys ORDER BY created_at').all() as Array<{ id: string; key: string; label: string; created_at: number; active: number }>;
  return rows.map(row => ({
    id: row.id,
    key: row.key,
    label: row.label,
    keyPrefix: row.key.slice(0, 8) + '...',
    created_at: row.created_at,
    active: !!row.active,
  }));
}

export function revokeKey(id: string): boolean {
  const result = db!.prepare('UPDATE api_keys SET active = 0 WHERE id = ?').run(id);
  if (result.changes > 0) {
    rebuildCache();
    log.info(`Revoked key ${id}`);
    return true;
  }
  return false;
}

export function deleteKey(id: string): boolean {
  const result = db!.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
  if (result.changes > 0) {
    rebuildCache();
    log.info(`Deleted key ${id}`);
    return true;
  }
  return false;
}

function rebuildCache(): void {
  const rows = db!.prepare('SELECT key, id FROM api_keys WHERE active = 1').all() as Array<{ key: string; id: string }>;
  cache = new Map(rows.map(r => [r.key, r.id]));
}

function generateId(): string {
  return randomBytes(8).toString('base64url');
}
