/**
 * Browser Launcher
 * Spawns Brave browser with CDP (Chrome DevTools Protocol) enabled.
 * Parameterized for per-tenant use — accepts display, cdpPort, userDataDir.
 */

import { spawn } from 'child_process';
import { readdirSync, existsSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const BRAVE_PATH = '/usr/bin/brave-browser';
const EXTENSIONS_DIR = '/home/user/browser/extensions';
const RESTART_DELAY_MS = 2000;

function getExtensionPaths() {
  if (!existsSync(EXTENSIONS_DIR)) return [];
  try {
    return readdirSync(EXTENSIONS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && existsSync(join(EXTENSIONS_DIR, d.name, 'manifest.json')))
      .map(d => join(EXTENSIONS_DIR, d.name));
  } catch {
    return [];
  }
}

/**
 * Build browser launch arguments.
 * @param {{ cdpPort: number, userDataDir: string, proxyServer?: string }} config
 */
export function getBrowserArgs({ cdpPort, userDataDir, proxyServer }) {
  const extensions = getExtensionPaths();

  return [
    // CDP remote debugging
    `--remote-debugging-port=${cdpPort}`,
    '--remote-debugging-address=127.0.0.1',

    // User data
    `--user-data-dir=${userDataDir}`,

    // SOCKS proxy for VPN routing (if assigned)
    // SOCKS5 inherently resolves DNS inside the VPN namespace — no extra flags needed.
    ...(proxyServer ? [
      `--proxy-server=socks5://${proxyServer}`,
      // Local CDP connections must bypass SOCKS (they're on localhost, not through VPN)
      '--proxy-bypass-list=127.0.0.1;localhost;<local>',
    ] : []),

    // Window
    '--start-maximized',
    '--no-startup-window',

    // GPU — use EGL for hardware-accelerated path (falls back gracefully without GPU)
    // Note: SwiftShader (--use-angle=swiftshader-webgl) provides WebGL but is detected
    // by Cloudflare Turnstile as a software renderer, causing challenge failures.
    '--disable-software-rasterizer',
    '--use-gl=egl',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-accelerated-2d-canvas',
    '--disable-dev-shm-usage',

    // Media devices — appear more like a real browser
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',

    // Extensions
    ...(extensions.length ? [`--load-extension=${extensions.join(',')}`] : []),

    // Timezone & language
    `--timezone=${process.env.TZ || 'Europe/Amsterdam'}`,
    '--lang=en-US,en',
    '--accept-lang=en-US,en;q=0.9',

    // Anti-detection
    '--disable-blink-features=AutomationControlled',
    '--exclude-switches=enable-automation',

    // WebRTC — prevent leaking internal IPs
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--enforce-webrtc-ip-permission-check',

    // Disable Brave bloat
    '--disable-brave-rewards',
    '--disable-brave-wallet',
    '--disable-brave-news',
    '--disable-ai-chat',          // Leo AI
    '--disable-brave-vpn',
    '--disable-brave-wayback-machine',
    '--disable-ntp-sponsored-images',
    '--disable-ntp-most-visited',

    // Clean start page (about:blank)
    '--homepage=about:blank',

    // Disable noisy Chromium features
    '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,VizDisplayCompositor,BraveRewards,BraveWallet,BraveVPN,BraveAIChat,BraveNews,BraveNTPSponsoredImages,DnsOverHttps',
    // Note: --disable-component-extensions-with-background-pages is intentionally
    // NOT used here as it disables Brave Shields (ad blocker).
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

/**
 * Clean stale lock files from a user data directory.
 * @param {string} userDataDir
 */
function cleanStaleLocks(userDataDir) {
  const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
  for (const file of lockFiles) {
    const p = join(userDataDir, file);
    try { rmSync(p, { force: true }); } catch { /* ignore */ }
  }
  // Remove session restore files to prevent crash recovery from reopening old tabs
  for (const file of ['Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']) {
    const p = join(userDataDir, 'Default', file);
    try { rmSync(p, { force: true }); } catch { /* ignore */ }
  }
}

/**
 * Patch Brave preferences to disable bloat features before launch.
 * @param {string} userDataDir
 */
function patchPreferences(userDataDir) {
  const prefsPath = join(userDataDir, 'Default', 'Preferences');
  const localStatePath = join(userDataDir, 'Local State');

  // Ensure Default profile dir exists
  mkdirSync(join(userDataDir, 'Default'), { recursive: true });

  // Patch Default/Preferences
  let prefs = {};
  try { prefs = JSON.parse(readFileSync(prefsPath, 'utf8')); } catch { /* fresh profile */ }

  // Disable Brave Rewards
  prefs.brave = prefs.brave || {};
  prefs.brave.rewards = prefs.brave.rewards || {};
  prefs.brave.rewards.show_brave_rewards_button_in_location_bar = false;
  prefs.brave.rewards.inline_tip_buttons_enabled = false;
  prefs.brave.enable_rewards = false;

  // Disable Brave Wallet
  prefs.brave.wallet = prefs.brave.wallet || {};
  prefs.brave.wallet.default_wallet2 = 0; // 0 = None
  prefs.brave.wallet.show_wallet_icon_on_toolbar = false;

  // Disable Brave News
  prefs.brave.today = prefs.brave.today || {};
  prefs.brave.today.opted_in = false;
  prefs.brave.today.show_on_ntp = false;

  // Disable Leo AI chat
  prefs.brave.ai_chat = { enabled: false, show_toolbar_button: false };

  // Disable Brave VPN
  prefs.brave.brave_vpn = { show_button: false };

  // Clean new tab page: no sponsored images, no stats, no rewards widget
  prefs.brave.new_tab_page = {
    hide_all_widgets: true,
    show_background_image: false,
    show_branded_background_image: false,
    show_clock: true,
    show_stats: false,
    show_rewards: false,
    show_together: false,
    show_brave_talk: false,
    show_gemini: false,
    show_binance: false,
    show_cryptodotcom: false,
    show_ftx: false,
  };

  // Set homepage to about:blank
  prefs.homepage = 'about:blank';
  prefs.homepage_is_newtabpage = false;
  prefs.session = prefs.session || {};
  prefs.session.restore_on_startup = 4; // 4 = open URLs
  prefs.session.startup_urls = ['about:blank'];

  // Mark profile as cleanly exited to prevent crash recovery restoring old tabs
  prefs.profile = prefs.profile || {};
  prefs.profile.exited_cleanly = true;
  prefs.profile.exit_type = 'Normal';

  // Disable Brave wayback machine
  prefs.brave.wayback_machine_enabled = false;

  writeFileSync(prefsPath, JSON.stringify(prefs));

  // Patch Local State for features that live there
  let localState = {};
  try { localState = JSON.parse(readFileSync(localStatePath, 'utf8')); } catch { /* fresh */ }

  localState.browser = localState.browser || {};
  localState.browser.enabled_labs_experiments = localState.browser.enabled_labs_experiments || [];

  writeFileSync(localStatePath, JSON.stringify(localState));
}

/**
 * Poll the CDP /json/version endpoint until it responds.
 * @param {number} cdpPort
 * @param {number} [timeoutMs=30000]
 */
export async function waitForCdp(cdpPort, timeoutMs = 30000) {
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

/**
 * Check if a CDP port is responding.
 * @param {number} cdpPort
 * @returns {Promise<boolean>}
 */
export async function isPortRunning(cdpPort) {
  try {
    const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Launch a browser and return a handle with process info and auto-restart support.
 * @param {{ display: number, cdpPort: number, userDataDir: string, proxyServer?: string }} config
 * @returns {Promise<{ process: import('child_process').ChildProcess, cdpPort: number, display: number, onExit: (cb: Function) => void, stop: () => void }>}
 */
export async function launchBrowser({ display, cdpPort, userDataDir, proxyServer }) {
  cleanStaleLocks(userDataDir);
  patchPreferences(userDataDir);

  const args = getBrowserArgs({ cdpPort, userDataDir, proxyServer });
  console.log(`[Launcher] Launching Brave on :${display} CDP:${cdpPort}...`);

  const browserProcess = spawn(BRAVE_PATH, args, {
    env: { ...process.env, DISPLAY: `:${display}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const exitCallbacks = [];

  browserProcess.stdout.on('data', (data) => {
    const line = data.toString().trim();
    if (line) console.log(`[brave:${display}] ${line}`);
  });

  browserProcess.stderr.on('data', (data) => {
    const line = data.toString().trim();
    if (line && (!line.includes('ERROR:') || line.includes('DevTools listening'))) {
      console.log(`[brave:${display}] ${line}`);
    }
  });

  browserProcess.on('exit', (code, signal) => {
    console.log(`[Launcher] Browser on :${display} exited (code: ${code}, signal: ${signal})`);
    for (const cb of exitCallbacks) {
      try { cb(code, signal); } catch {}
    }
  });

  // Wait for CDP to be ready
  await waitForCdp(cdpPort);
  console.log(`[Launcher] Browser ready on :${display} — CDP at http://127.0.0.1:${cdpPort}`);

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
