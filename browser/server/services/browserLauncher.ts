/**
 * Browser Launcher
 * Spawns Brave browser with CDP (Chrome DevTools Protocol) enabled.
 * Parameterized for per-tenant use — accepts display, cdpPort, userDataDir.
 */

import { spawn } from 'child_process';
import { readdirSync, existsSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { BrowserHandle } from './types.js';

const log = createLogger('Launcher');
const BRAVE_PATH = '/usr/bin/brave-browser';
const EXTENSIONS_DIR = '/home/user/browser/extensions';

function getExtensionPaths(): string[] {
  if (!existsSync(EXTENSIONS_DIR)) return [];
  try {
    return readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && existsSync(join(EXTENSIONS_DIR, d.name, 'manifest.json')))
      .map(d => join(EXTENSIONS_DIR, d.name));
  } catch {
    return [];
  }
}

export function getBrowserArgs({ cdpPort, userDataDir, proxyServer }: { cdpPort: number; userDataDir: string; proxyServer?: string }): string[] {
  const extensions = getExtensionPaths();

  return [
    `--remote-debugging-port=${cdpPort}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`,
    ...(proxyServer ? [
      `--proxy-server=socks5://${proxyServer}`,
      '--proxy-bypass-list=127.0.0.1;localhost;<local>',
    ] : []),
    '--start-maximized',
    '--no-startup-window',
    '--disable-software-rasterizer',
    '--use-gl=egl',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-accelerated-2d-canvas',
    '--disable-dev-shm-usage',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    ...(extensions.length ? [`--load-extension=${extensions.join(',')}`] : []),
    `--timezone=${config.timezone}`,
    '--lang=en-US,en',
    '--accept-lang=en-US,en;q=0.9',
    '--disable-blink-features=AutomationControlled',
    '--exclude-switches=enable-automation',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--enforce-webrtc-ip-permission-check',
    '--disable-brave-rewards',
    '--disable-brave-wallet',
    '--disable-brave-news',
    '--disable-ai-chat',
    '--disable-brave-vpn',
    '--disable-brave-wayback-machine',
    '--disable-ntp-sponsored-images',
    '--disable-ntp-most-visited',
    '--homepage=about:blank',
    '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,VizDisplayCompositor,BraveRewards,BraveWallet,BraveVPN,BraveAIChat,BraveNews,BraveNTPSponsoredImages,DnsOverHttps',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-client-side-phishing-detection',
    '--disable-sync',
    '--metrics-recording-only',
    '--disable-default-apps',
    '--mute-audio',
    '--no-default-browser-check',
    '--no-first-run',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-ipc-flooding-protection',
    '--password-store=basic',
    '--use-mock-keychain',
    '--force-fieldtrials=*BackgroundTracing/default/',
    '--disable-hang-monitor',
    '--disable-prompt-on-repost',
    '--disable-session-crashed-bubble',
    '--disable-domain-reliability',
    '--propagate-iph-for-testing',
  ];
}

function cleanStaleLocks(userDataDir: string): void {
  const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
  for (const file of lockFiles) {
    const p = join(userDataDir, file);
    try { rmSync(p, { force: true }); } catch { /* ignore */ }
  }
  for (const file of ['Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']) {
    const p = join(userDataDir, 'Default', file);
    try { rmSync(p, { force: true }); } catch { /* ignore */ }
  }
}

function patchPreferences(userDataDir: string): void {
  const prefsPath = join(userDataDir, 'Default', 'Preferences');
  const localStatePath = join(userDataDir, 'Local State');

  mkdirSync(join(userDataDir, 'Default'), { recursive: true });

  let prefs: any = {};
  try { prefs = JSON.parse(readFileSync(prefsPath, 'utf8')); } catch { /* fresh profile */ }

  prefs.brave = prefs.brave || {};
  prefs.brave.rewards = prefs.brave.rewards || {};
  prefs.brave.rewards.show_brave_rewards_button_in_location_bar = false;
  prefs.brave.rewards.inline_tip_buttons_enabled = false;
  prefs.brave.enable_rewards = false;
  prefs.brave.wallet = prefs.brave.wallet || {};
  prefs.brave.wallet.default_wallet2 = 0;
  prefs.brave.wallet.show_wallet_icon_on_toolbar = false;
  prefs.brave.today = prefs.brave.today || {};
  prefs.brave.today.opted_in = false;
  prefs.brave.today.show_on_ntp = false;
  prefs.brave.ai_chat = { enabled: false, show_toolbar_button: false };
  prefs.brave.brave_vpn = { show_button: false };
  prefs.brave.new_tab_page = {
    hide_all_widgets: true, show_background_image: false, show_branded_background_image: false,
    show_clock: true, show_stats: false, show_rewards: false, show_together: false,
    show_brave_talk: false, show_gemini: false, show_binance: false,
    show_cryptodotcom: false, show_ftx: false,
  };
  prefs.homepage = 'about:blank';
  prefs.homepage_is_newtabpage = false;
  prefs.session = prefs.session || {};
  prefs.session.restore_on_startup = 4;
  prefs.session.startup_urls = ['about:blank'];
  prefs.profile = prefs.profile || {};
  prefs.profile.exited_cleanly = true;
  prefs.profile.exit_type = 'Normal';
  prefs.brave.wayback_machine_enabled = false;

  writeFileSync(prefsPath, JSON.stringify(prefs));

  let localState: any = {};
  try { localState = JSON.parse(readFileSync(localStatePath, 'utf8')); } catch { /* fresh */ }
  localState.browser = localState.browser || {};
  localState.browser.enabled_labs_experiments = localState.browser.enabled_labs_experiments || [];
  writeFileSync(localStatePath, JSON.stringify(localState));
}

export async function waitForCdp(cdpPort: number, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
      if (res.ok) return;
    } catch {
      // Not ready yet
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`CDP did not become available on port ${cdpPort} within ${timeoutMs}ms`);
}

export async function isPortRunning(cdpPort: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

export async function launchBrowser({ display, cdpPort, userDataDir, proxyServer }: { display: number; cdpPort: number; userDataDir: string; proxyServer?: string }): Promise<BrowserHandle> {
  cleanStaleLocks(userDataDir);
  patchPreferences(userDataDir);

  const args = getBrowserArgs({ cdpPort, userDataDir, proxyServer });
  log.info(`Launching Brave on :${display} CDP:${cdpPort}...`);

  const browserProcess = spawn(BRAVE_PATH, args, {
    env: { ...process.env, DISPLAY: `:${display}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const exitCallbacks: Array<(code: number | null, signal: string | null) => void> = [];

  browserProcess.stdout!.on('data', (data: Buffer) => {
    const line = data.toString().trim();
    if (line) log.info(`[brave:${display}] ${line}`);
  });

  browserProcess.stderr!.on('data', (data: Buffer) => {
    const line = data.toString().trim();
    if (line && (!line.includes('ERROR:') || line.includes('DevTools listening'))) {
      log.info(`[brave:${display}] ${line}`);
    }
  });

  browserProcess.on('exit', (code, signal) => {
    log.info(`Browser on :${display} exited (code: ${code}, signal: ${signal})`);
    for (const cb of exitCallbacks) {
      try { cb(code, signal); } catch {}
    }
  });

  await waitForCdp(cdpPort);
  log.info(`Browser ready on :${display} — CDP at http://127.0.0.1:${cdpPort}`);

  return {
    process: browserProcess,
    cdpPort,
    display,
    onExit(cb) { exitCallbacks.push(cb); },
    stop() {
      if (browserProcess && !browserProcess.killed) {
        browserProcess.kill('SIGTERM');
        setTimeout(() => {
          try { if (!browserProcess.killed) browserProcess.kill('SIGKILL'); } catch {}
        }, 5000);
      }
    },
  };
}
