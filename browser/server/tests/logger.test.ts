import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createLogger } from '../services/logger.js';

describe('logger', () => {
  let consoleSpy: { log: any; warn: any; error: any };

  beforeEach(() => {
    consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prefixes messages with tag', () => {
    const log = createLogger('Test');
    log.info('hello');
    expect(consoleSpy.log).toHaveBeenCalledWith('[Test]', 'hello');
  });

  it('uses console.warn for warn level', () => {
    const log = createLogger('W');
    log.warn('warning message');
    expect(consoleSpy.warn).toHaveBeenCalledWith('[W]', 'warning message');
  });

  it('uses console.error for error level', () => {
    const log = createLogger('E');
    log.error('error message');
    expect(consoleSpy.error).toHaveBeenCalledWith('[E]', 'error message');
  });

  it('passes multiple arguments', () => {
    const log = createLogger('Multi');
    log.info('a', 'b', 'c');
    expect(consoleSpy.log).toHaveBeenCalledWith('[Multi]', 'a', 'b', 'c');
  });
});
