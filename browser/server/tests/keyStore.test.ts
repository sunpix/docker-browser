import { describe, it, expect, beforeEach } from 'vitest';
import { initKeyStore, createKey, resolveKey, listKeys, revokeKey, deleteKey } from '../services/keyStore.js';

describe('keyStore', () => {
  beforeEach(() => {
    initKeyStore(':memory:');
  });

  it('creates a key with correct fields', () => {
    const key = createKey('Test Label');
    expect(key.id).toBeTruthy();
    expect(key.key).toMatch(/^fb_/);
    expect(key.label).toBe('Test Label');
    expect(key.created_at).toBeGreaterThan(0);
  });

  it('resolves valid key to tenantId', () => {
    const { key, id } = createKey('Resolve Test');
    const result = resolveKey(key);
    expect(result.valid).toBe(true);
    expect(result.tenantId).toBe(id);
  });

  it('resolves invalid key as invalid', () => {
    const result = resolveKey('invalid_key_123');
    expect(result.valid).toBe(false);
    expect(result.tenantId).toBeNull();
  });

  it('resolves null/undefined as invalid', () => {
    expect(resolveKey(null).valid).toBe(false);
    expect(resolveKey(undefined).valid).toBe(false);
  });

  it('lists created keys', () => {
    createKey('Key A');
    createKey('Key B');
    const keys = listKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0].label).toBe('Key A');
    expect(keys[1].label).toBe('Key B');
  });

  it('revokes a key making it unresolvable', () => {
    const { key, id } = createKey('Revoke Test');
    expect(resolveKey(key).valid).toBe(true);

    const ok = revokeKey(id);
    expect(ok).toBe(true);
    expect(resolveKey(key).valid).toBe(false);
  });

  it('revoked key still appears in listKeys', () => {
    const { id } = createKey('Still Listed');
    revokeKey(id);
    const keys = listKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0].active).toBe(false);
  });

  it('deletes a key permanently', () => {
    const { id } = createKey('Delete Me');
    const ok = deleteKey(id);
    expect(ok).toBe(true);
    expect(listKeys()).toHaveLength(0);
  });
});
