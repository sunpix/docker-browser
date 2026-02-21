/**
 * Rate Limiter
 * Simple in-memory sliding window rate limiter.
 * No external dependencies.
 */

/** @type {Map<string, number[]>} tenantId → sorted timestamp array */
const windows = new Map();

/**
 * Check if a request is allowed under the rate limit.
 * @param {string} key - Rate limit key (e.g. tenantId or tenantId:endpoint)
 * @param {{ windowMs: number, max: number }} opts
 * @returns {{ allowed: boolean, remaining: number, retryAfterMs: number }}
 */
export function checkRate(key, { windowMs, max }) {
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
