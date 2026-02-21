/**
 * Browser Launcher
 * Spawns Brave browser with CDP (Chrome DevTools Protocol) enabled.
 * Handles crash detection and auto-restart.
 */

import { spawn } from 'child_process';
import { readdirSync, existsSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const BRAVE_PATH = '/usr/bin/brave-browser';
const USER_DATA_DIR = '/home/user/.config/chromium';
const EXTENSIONS_DIR = '/home/user/browser/extensions';
const CDP_PORT = parseInt(process.env.CDP_PORT) || 9222;
const RESTART_DELAY_MS = 2000;

let browserProcess = null;
let restarting = false;
let stopped = false;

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

function getBrowserArgs() {
  const extensions = getExtensionPaths();

  return [
    // CDP remote debugging
    `--remote-debugging-port=${CDP_PORT}`,
    '--remote-debugging-address=127.0.0.1',

    // User data
    `--user-data-dir=${USER_DATA_DIR}`,

    // Window
    '--start-maximized',

    // GPU — enable hardware acceleration to avoid SwiftShader detection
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

    // Timezone
    `--timezone=${process.env.TZ || 'Europe/Amsterdam'}`,

    // Anti-detection
    '--exclude-switches=enable-automation',

    // Disable Brave bloat
    '--disable-brave-rewards',
    '--disable-brave-wallet',
    '--disable-brave-news',
    '--disable-ai-chat',          // Leo AI
    '--disable-brave-vpn',
    '--disable-brave-wayback-machine',
    '--disable-ntp-sponsored-images',

    // Clean start page (about:blank)
    '--homepage=about:blank',

    // Disable noisy Chromium features
    '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,VizDisplayCompositor,BraveRewards,BraveWallet,BraveVPN,BraveAIChat,BraveNews,BraveNTPSponsoredImages',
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
    '--disable-domain-reliability',
    '--propagate-iph-for-testing',
  ];
}

function cleanStaleLocks() {
  const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
  for (const file of lockFiles) {
    const p = join(USER_DATA_DIR, file);
    try { rmSync(p, { force: true }); } catch { /* ignore */ }
  }
}

/**
 * Patch Brave preferences to disable bloat features before launch.
 */
function patchPreferences() {
  const prefsPath = join(USER_DATA_DIR, 'Default', 'Preferences');
  const localStatePath = join(USER_DATA_DIR, 'Local State');

  // Ensure Default profile dir exists
  mkdirSync(join(USER_DATA_DIR, 'Default'), { recursive: true });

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

  // Disable Brave wayback machine
  prefs.brave.wayback_machine_enabled = false;

  writeFileSync(prefsPath, JSON.stringify(prefs));
  console.log('Patched Brave preferences (disabled rewards, wallet, news, leo, vpn, ntp bloat)');

  // Patch Local State for features that live there
  let localState = {};
  try { localState = JSON.parse(readFileSync(localStatePath, 'utf8')); } catch { /* fresh */ }

  localState.browser = localState.browser || {};
  localState.browser.enabled_labs_experiments = localState.browser.enabled_labs_experiments || [];

  writeFileSync(localStatePath, JSON.stringify(localState));
}

/**
 * Launch the browser and return a promise that resolves when CDP is ready.
 */
export async function launchBrowser() {
  if (browserProcess) {
    console.log('Browser already running (PID:', browserProcess.pid, ')');
    return;
  }

  cleanStaleLocks();
  patchPreferences();

  const args = getBrowserArgs();
  console.log(`Launching Brave browser with CDP on port ${CDP_PORT}...`);

  browserProcess = spawn(BRAVE_PATH, args, {
    env: { ...process.env, DISPLAY: process.env.DISPLAY || ':99' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  browserProcess.stdout.on('data', (data) => {
    const line = data.toString().trim();
    if (line) console.log(`[brave] ${line}`);
  });

  browserProcess.stderr.on('data', (data) => {
    const line = data.toString().trim();
    if (line && (!line.includes('ERROR:') || line.includes('DevTools listening'))) {
      console.log(`[brave] ${line}`);
    }
  });

  browserProcess.on('exit', (code, signal) => {
    console.log(`Browser exited (code: ${code}, signal: ${signal})`);
    browserProcess = null;

    if (!stopped && !restarting) {
      restarting = true;
      console.log(`Auto-restarting browser in ${RESTART_DELAY_MS}ms...`);
      setTimeout(async () => {
        restarting = false;
        try {
          await launchBrowser();
          console.log('Browser restarted successfully');
        } catch (err) {
          console.error('Failed to restart browser:', err);
        }
      }, RESTART_DELAY_MS);
    }
  });

  // Wait for CDP to be ready
  await waitForCdp();
  console.log(`Browser ready — CDP available at http://127.0.0.1:${CDP_PORT}`);
}

/**
 * Poll the CDP /json/version endpoint until it responds.
 */
async function waitForCdp(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (res.ok) return;
    } catch {
      // Not ready yet
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`CDP did not become available within ${timeoutMs}ms`);
}

/**
 * Get the CDP WebSocket debugger URL from the browser.
 */
export async function getCdpEndpoint() {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
  const data = await res.json();
  return data.webSocketDebuggerUrl;
}

/**
 * Get the CDP port.
 */
export function getCdpPort() {
  return CDP_PORT;
}

/**
 * Check if browser process is alive.
 */
export function isRunning() {
  return browserProcess !== null && !browserProcess.killed;
}

/**
 * Stop the browser gracefully.
 */
export function stopBrowser() {
  stopped = true;
  if (browserProcess) {
    console.log('Stopping browser...');
    browserProcess.kill('SIGTERM');
    setTimeout(() => {
      if (browserProcess) {
        browserProcess.kill('SIGKILL');
      }
    }, 5000);
  }
}
