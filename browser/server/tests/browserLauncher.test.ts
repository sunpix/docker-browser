import { describe, it, expect } from 'vitest';
import { getBrowserArgs } from '../services/browserLauncher.js';

describe('getBrowserArgs', () => {
  it('includes CDP port flag', () => {
    const args = getBrowserArgs({ cdpPort: 9223, userDataDir: '/tmp/test' });
    expect(args).toContain('--remote-debugging-port=9223');
  });

  it('includes user data dir', () => {
    const args = getBrowserArgs({ cdpPort: 9223, userDataDir: '/tmp/test-data' });
    expect(args).toContain('--user-data-dir=/tmp/test-data');
  });

  it('includes proxy when specified', () => {
    const args = getBrowserArgs({ cdpPort: 9223, userDataDir: '/tmp/test', proxyServer: '10.200.1.2:1080' });
    expect(args).toContain('--proxy-server=socks5://10.200.1.2:1080');
    expect(args.some(a => a.includes('proxy-bypass-list'))).toBe(true);
  });

  it('excludes proxy flags when not specified', () => {
    const args = getBrowserArgs({ cdpPort: 9223, userDataDir: '/tmp/test' });
    expect(args.some(a => a.includes('proxy-server'))).toBe(false);
  });

  it('always includes stealth flags', () => {
    const args = getBrowserArgs({ cdpPort: 9223, userDataDir: '/tmp/test' });
    expect(args).toContain('--disable-blink-features=AutomationControlled');
    expect(args).toContain('--exclude-switches=enable-automation');
  });

  it('binds CDP to localhost', () => {
    const args = getBrowserArgs({ cdpPort: 9223, userDataDir: '/tmp/test' });
    expect(args).toContain('--remote-debugging-address=127.0.0.1');
  });
});
