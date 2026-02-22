import { describe, it, expect, beforeEach } from 'vitest';
import { initSessionStore, saveSessionState, loadSessionState, deleteSessionState, deleteExpiredSessions, saveTenantVpnPref, loadTenantVpnPref, deleteTenantVpnPref, deleteTenantSessions } from '../services/sessionStore.js';

describe('sessionStore', () => {
  beforeEach(() => {
    initSessionStore(':memory:');
  });

  it('round-trips session state', () => {
    const state = { cookies: [{ name: 'test', value: '123' }], origins: [] };
    saveSessionState('tenant1', 'session1', state);
    const loaded = loadSessionState('tenant1', 'session1');
    expect(loaded).toEqual(state);
  });

  it('returns null for non-existent session', () => {
    expect(loadSessionState('nobody', 'nothing')).toBeNull();
  });

  it('overwrites existing session state', () => {
    saveSessionState('t', 's', { cookies: [{ a: 1 }], origins: [] });
    saveSessionState('t', 's', { cookies: [{ b: 2 }], origins: [] });
    const loaded: any = loadSessionState('t', 's');
    expect(loaded.cookies).toEqual([{ b: 2 }]);
  });

  it('deletes session state', () => {
    saveSessionState('t', 's', { cookies: [], origins: [] });
    deleteSessionState('t', 's');
    expect(loadSessionState('t', 's')).toBeNull();
  });

  it('deletes tenant sessions', () => {
    saveSessionState('t1', 'a', { cookies: [], origins: [] });
    saveSessionState('t1', 'b', { cookies: [], origins: [] });
    saveSessionState('t2', 'c', { cookies: [], origins: [] });
    const deleted = deleteTenantSessions('t1');
    expect(deleted).toBe(2);
    expect(loadSessionState('t2', 'c')).not.toBeNull();
  });

  it('round-trips VPN preferences', () => {
    saveTenantVpnPref('t1', 'nl-ams-wg-001');
    expect(loadTenantVpnPref('t1')).toBe('nl-ams-wg-001');
  });

  it('deletes VPN preferences', () => {
    saveTenantVpnPref('t1', 'config');
    deleteTenantVpnPref('t1');
    expect(loadTenantVpnPref('t1')).toBeNull();
  });

  it('returns null for non-existent VPN pref', () => {
    expect(loadTenantVpnPref('nobody')).toBeNull();
  });
});
