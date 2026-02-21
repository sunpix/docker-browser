/**
 * FrontBrowser v3
 * Exposes a Brave browser's CDP WebSocket for remote Playwright/Puppeteer connections.
 * Includes a web dashboard with script runner and demo scripts.
 */

import { launchBrowser, getCdpEndpoint, isRunning, stopBrowser, getCdpPort } from './services/browserLauncher.mjs';
import { startProxy, getActiveConnections, stopProxy } from './services/cdpProxy.mjs';
import { startCleanup, stopCleanup, disconnectAll } from './services/sessionManager.mjs';

const PROXY_PORT = parseInt(process.env.API_PORT) || 3000;
const startTime = Date.now();

async function main() {
  console.log('');
  console.log('==========================================');
  console.log('  FrontBrowser v3 — CDP Remote Access');
  console.log('==========================================');
  console.log('');

  // 1. Launch the browser
  await launchBrowser();

  // 2. Get CDP endpoint info
  const cdpEndpoint = await getCdpEndpoint();
  console.log(`CDP endpoint: ${cdpEndpoint}`);

  // 3. Start the auth proxy
  startProxy(() => getHealthInfo(cdpEndpoint));

  // 4. Start session cleanup
  startCleanup();

  console.log('');
  console.log('Ready for connections:');
  console.log(`  Dashboard:  http://localhost:${PROXY_PORT}/`);
  console.log(`  Health:     http://localhost:${PROXY_PORT}/health`);
  console.log(`  VNC:        http://localhost:${PROXY_PORT}/vnc`);
  console.log(`  Run script: POST http://localhost:${PROXY_PORT}/run`);
  console.log('');
  console.log('Connect with Playwright:');
  console.log(`  const browser = await chromium.connectOverCDP('http://localhost:${PROXY_PORT}?apiKey=...');`);
  console.log('');
}

function getHealthInfo(cdpEndpoint) {
  return {
    name: 'frontbrowser',
    version: '3.0.0',
    status: isRunning() ? 'ok' : 'browser_down',
    browserRunning: isRunning(),
    cdpPort: getCdpPort(),
    wsEndpoint: cdpEndpoint,
    activeConnections: getActiveConnections(),
    uptime: Math.floor((Date.now() - startTime) / 1000),
  };
}

// Graceful shutdown
function shutdown(signal) {
  console.log(`\nReceived ${signal}, shutting down...`);
  stopCleanup();
  disconnectAll();
  stopProxy();
  stopBrowser();
  setTimeout(() => process.exit(0), 2000);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
