/**
 * Route Helpers
 * Shared utility functions for route handlers.
 */

import { checkRate } from '../services/rateLimiter.js';
import { resolveKey, getKeyInfo } from '../services/keyStore.js';
import { config } from '../services/config.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { KeyResolution } from '../services/types.js';

const MAX_BODY_SIZE = config.maxBodySize;
const ADMIN_KEY = config.adminKey;

export function resolveApiKey(req: IncomingMessage): KeyResolution {
  const apiKeyFromHeader = req.headers['x-api-key'] as string | undefined;
  const url = new URL(req.url!, `http://${req.headers.host}`);
  const apiKeyFromQuery = url.searchParams.get('apiKey');
  const rawKey = apiKeyFromHeader || apiKeyFromQuery || undefined;
  return resolveKey(rawKey);
}

export function validateAdminKey(req: IncomingMessage): boolean {
  if (!ADMIN_KEY) return false;
  const key = req.headers['x-api-key'] as string | undefined;
  return key === ADMIN_KEY;
}

export function getSessionId(url: URL, body?: any): string {
  return url.searchParams.get('session') || body?.session || 'default';
}

export function getVpnConfig(url: URL, body?: any): string | null {
  return url.searchParams.get('vpn') || body?.vpn || null;
}

export function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export function applyRateLimit(res: ServerResponse, key: string, opts: { windowMs: number; max: number }): boolean {
  const { allowed, remaining, retryAfterMs } = checkRate(key, opts);
  if (!allowed) {
    res.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Too many requests', retryAfterMs }));
    return true;
  }
  return false;
}

export { getKeyInfo };
