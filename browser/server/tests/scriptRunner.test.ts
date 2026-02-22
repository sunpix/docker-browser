import { describe, it, expect } from 'vitest';
import { validateCode } from '../services/scriptRunner.js';

describe('validateCode', () => {
  it('allows safe code', () => {
    expect(() => validateCode('await page.goto("https://example.com")')).not.toThrow();
    expect(() => validateCode('const x = 1 + 2')).not.toThrow();
    expect(() => validateCode('console.log("hello")')).not.toThrow();
  });

  it('blocks dynamic import', () => {
    expect(() => validateCode('const m = await import("fs")')).toThrow('dynamic import');
  });

  it('blocks process access', () => {
    expect(() => validateCode('process.exit(1)')).toThrow('process');
  });

  it('blocks require', () => {
    expect(() => validateCode('const fs = require("fs")')).toThrow('require()');
  });

  it('blocks globalThis', () => {
    expect(() => validateCode('globalThis.foo = 1')).toThrow('globalThis');
  });

  it('blocks global', () => {
    expect(() => validateCode('global.foo = 1')).toThrow('global');
  });
});
