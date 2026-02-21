/**
 * Browser Launcher
 * Spawns Brave browser with CDP (Chrome DevTools Protocol) enabled.
 * Handles crash detection and auto-restart.
 */

import { spawn } from 'child_process';
import { readdirSync, existsSync, rmSync } from 'fs';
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

    // Disable noisy features
    '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,AutofillServerCommunication,PrivacySandboxSettings4,VizDisplayCompositor',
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
 * Launch the browser and return a promise that resolves when CDP is ready.
 */
export async function launchBrowser() {
  if (browserProcess) {
    console.log('Browser already running (PID:', browserProcess.pid, ')');
    return;
  }

  cleanStaleLocks();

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
