/**
 * AI Code Cache
 * Caches LLM-generated Playwright code for replay on identical instructions.
 * Key: hash(hostname + normalized instruction)
 * Storage: JSON file, TTL-based expiration.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { createHash } from 'crypto';
import { dirname } from 'path';

const CACHE_PATH = process.env.AI_CACHE_PATH || '/home/user/.config/frontbrowser/ai-cache.json';
const TTL_MS = parseInt(process.env.AI_CACHE_TTL_DAYS || '7') * 24 * 60 * 60 * 1000;

let cache = null;

function loadCache() {
  if (cache) return cache;
  try {
    cache = JSON.parse(readFileSync(CACHE_PATH, 'utf-8'));
  } catch {
    cache = {};
  }
  return cache;
}

function saveCache() {
  try {
    mkdirSync(dirname(CACHE_PATH), { recursive: true });
    writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
  } catch (err) {
    console.error('Failed to save AI cache:', err.message);
  }
}

function makeKey(tenantId, domain, instruction) {
  const normalized = instruction.toLowerCase().trim().replace(/\s+/g, ' ');
  return createHash('sha256').update(`${tenantId}:${domain}:${normalized}`).digest('hex').slice(0, 16);
}

/**
 * Look up cached code for a tenant + domain + instruction triple.
 * Returns { code, createdAt, successCount, lastUsed } or null.
 */
export function getCached(tenantId, domain, instruction) {
  const store = loadCache();
  const key = makeKey(tenantId, domain, instruction);
  const entry = store[key];
  if (!entry) return null;

  // TTL check
  if (Date.now() - entry.createdAt > TTL_MS) {
    delete store[key];
    saveCache();
    return null;
  }

  // Update usage stats
  entry.lastUsed = Date.now();
  entry.successCount = (entry.successCount || 0) + 1;
  saveCache();

  return entry;
}

/**
 * Store generated code for a tenant + domain + instruction triple.
 */
export function setCached(tenantId, domain, instruction, code) {
  const store = loadCache();
  const key = makeKey(tenantId, domain, instruction);
  store[key] = {
    tenantId,
    domain,
    instruction: instruction.trim(),
    code,
    createdAt: Date.now(),
    lastUsed: Date.now(),
    successCount: 0,
  };
  saveCache();
}

/**
 * Remove cached entry on execution failure.
 */
export function invalidate(tenantId, domain, instruction) {
  const store = loadCache();
  const key = makeKey(tenantId, domain, instruction);
  if (store[key]) {
    delete store[key];
    saveCache();
    return true;
  }
  return false;
}

/**
 * Wipe entire cache.
 */
export function clearAll() {
  cache = {};
  saveCache();
}
