import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkRate, pruneStaleKeys } from '../services/rateLimiter.js';

describe('rateLimiter', () => {
  beforeEach(() => {
    // Reset by pruning everything
    pruneStaleKeys(0);
  });

  it('allows requests under the limit', () => {
    const result = checkRate('test-key', { windowMs: 60000, max: 5 });
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(4);
    expect(result.retryAfterMs).toBe(0);
  });

  it('blocks at the limit', () => {
    const opts = { windowMs: 60000, max: 3 };
    checkRate('block-key', opts);
    checkRate('block-key', opts);
    checkRate('block-key', opts);
    const result = checkRate('block-key', opts);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  it('returns correct remaining count', () => {
    const opts = { windowMs: 60000, max: 5 };
    expect(checkRate('rem-key', opts).remaining).toBe(4);
    expect(checkRate('rem-key', opts).remaining).toBe(3);
    expect(checkRate('rem-key', opts).remaining).toBe(2);
  });

  it('uses independent keys', () => {
    const opts = { windowMs: 60000, max: 2 };
    checkRate('key-a', opts);
    checkRate('key-a', opts);
    expect(checkRate('key-a', opts).allowed).toBe(false);
    expect(checkRate('key-b', opts).allowed).toBe(true);
  });

  it('allows after window expires', () => {
    vi.useFakeTimers();
    const opts = { windowMs: 1000, max: 1 };
    checkRate('expire-key', opts);
    expect(checkRate('expire-key', opts).allowed).toBe(false);

    vi.advanceTimersByTime(1001);
    expect(checkRate('expire-key', opts).allowed).toBe(true);
    vi.useRealTimers();
  });

  it('pruneStaleKeys removes idle entries', () => {
    vi.useFakeTimers();
    checkRate('stale-1', { windowMs: 60000, max: 10 });
    checkRate('stale-2', { windowMs: 60000, max: 10 });

    vi.advanceTimersByTime(3600001);
    const pruned = pruneStaleKeys(3600000);
    expect(pruned).toBe(2);
    vi.useRealTimers();
  });
});
