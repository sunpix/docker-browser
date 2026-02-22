/**
 * Rate Limiter
 * Simple in-memory sliding window rate limiter.
 */

import type { RateLimitOpts, RateLimitResult } from './types.js';

const windows = new Map<string, number[]>();

export function checkRate(key: string, { windowMs, max }: RateLimitOpts): RateLimitResult {
  const now = Date.now();
  const cutoff = now - windowMs;

  let timestamps = windows.get(key);
  if (!timestamps) {
    timestamps = [];
    windows.set(key, timestamps);
  }

  // Remove expired entries
  while (timestamps.length > 0 && timestamps[0] <= cutoff) {
    timestamps.shift();
  }

  if (timestamps.length >= max) {
    const retryAfterMs = timestamps[0] + windowMs - now;
    return { allowed: false, remaining: 0, retryAfterMs };
  }

  timestamps.push(now);
  return { allowed: true, remaining: max - timestamps.length, retryAfterMs: 0 };
}

export function pruneStaleKeys(maxIdleMs = 3600000): number {
  const now = Date.now();
  let pruned = 0;
  for (const [key, timestamps] of windows) {
    if (timestamps.length === 0 || timestamps[timestamps.length - 1] < now - maxIdleMs) {
      windows.delete(key);
      pruned++;
    }
  }
  return pruned;
}
