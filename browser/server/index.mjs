/**
 * FrontBrowser v3
 * Exposes per-tenant Brave browsers with CDP WebSocket for remote Playwright/Puppeteer connections.
 * Browsers are spawned on-demand when a tenant first connects.
 * Includes a web dashboard with script runner and demo scripts.
 */

import { startProxy, getActiveConnections, stopProxy } from './services/cdpProxy.mjs';
import { startCleanup as startSessionCleanup, stopCleanup as stopSessionCleanup, disconnectAll } from './services/sessionManager.mjs';
import { startCleanup as startTenantCleanup, stopCleanup as stopTenantCleanup, destroyAll, getTenantsHealth } from './services/tenantBrowser.mjs';
import { initSessionStore } from './services/sessionStore.mjs';

const PROXY_PORT = parseInt(process.env.API_PORT) || 3000;
const startTime = Date.now();

async function main() {
  console.log('');
  console.log('==========================================');
  console.log('  FrontBrowser v3 — CDP Remote Access');
  console.log('  Per-tenant browser isolation');
  console.log('==========================================');
  console.log('');

  // 1. Initialize session persistence store
  initSessionStore();

  // 2. Start the auth proxy (browsers are launched on-demand per tenant)
  startProxy(() => getHealthInfo());

  // 3. Start session cleanup
  startSessionCleanup();

  // 4. Start tenant idle cleanup
  startTenantCleanup();

  console.log('');
  console.log('Ready for connections:');
  console.log(`  Dashboard:  http://localhost:${PROXY_PORT}/`);
  console.log(`  Health:     http://localhost:${PROXY_PORT}/health`);
  console.log(`  VNC:        http://localhost:${PROXY_PORT}/vnc`);
  console.log(`  Run script: POST http://localhost:${PROXY_PORT}/run`);
  console.log('');
  console.log('Browsers spawn on-demand per API key (tenant).');
  console.log('');
  console.log('Connect with Playwright:');
  console.log(`  const browser = await chromium.connectOverCDP('http://localhost:${PROXY_PORT}?apiKey=...');`);
  console.log('');
}

function getHealthInfo() {
  const tenants = getTenantsHealth();
  const anyRunning = tenants.length === 0 || tenants.some(t => t.running);
  return {
    name: 'frontbrowser',
    version: '3.0.0',
    status: anyRunning ? 'ok' : 'browser_down',
    browserRunning: anyRunning,
    activeTenants: tenants.length,
    tenants,
    activeConnections: getActiveConnections(),
    uptime: Math.floor((Date.now() - startTime) / 1000),
  };
}

// Graceful shutdown
function shutdown(signal) {
  console.log(`\nReceived ${signal}, shutting down...`);
  stopSessionCleanup();
  stopTenantCleanup();
  disconnectAll();
  stopProxy();
  destroyAll().then(() => {
    setTimeout(() => process.exit(0), 2000);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
