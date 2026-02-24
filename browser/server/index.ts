/**
 * FrontBrowser v3
 * Exposes per-tenant Brave browsers with CDP WebSocket for remote Playwright/Puppeteer connections.
 * Browsers are spawned on-demand when a tenant first connects.
 * Includes a web dashboard with script runner and demo scripts.
 */

import { startProxy, getActiveConnections, stopProxy } from './services/cdpProxy.js';
import { startCleanup as startSessionCleanup, stopCleanup as stopSessionCleanup, disconnectAll } from './services/sessionManager.js';
import { startCleanup as startTenantCleanup, stopCleanup as stopTenantCleanup, destroyAll, getTenantsHealth } from './services/tenantBrowser.js';
import { initSessionStore } from './services/sessionStore.js';
import { initAgentStore } from './services/agentStore.js';
import { initScraperStore } from './services/scraperStore.js';
import { config } from './services/config.js';
import { createLogger } from './services/logger.js';
import type { HealthInfo } from './services/types.js';

const log = createLogger('App');
const { apiPort: PROXY_PORT } = config;
const startTime = Date.now();

async function main(): Promise<void> {
  log.info('');
  log.info('==========================================');
  log.info('  FrontBrowser v3 — CDP Remote Access');
  log.info('  Per-tenant browser isolation');
  log.info('==========================================');
  log.info('');

  // 1. Initialize persistence stores
  initSessionStore();
  initAgentStore();
  initScraperStore();

  // 2. Start the auth proxy (browsers are launched on-demand per tenant)
  startProxy(() => getHealthInfo());

  // 3. Start session cleanup
  startSessionCleanup();

  // 4. Start tenant idle cleanup
  startTenantCleanup();

  log.info('');
  log.info('Ready for connections:');
  log.info(`  Dashboard:  http://localhost:${PROXY_PORT}/`);
  log.info(`  Health:     http://localhost:${PROXY_PORT}/health`);
  log.info(`  VNC:        http://localhost:${PROXY_PORT}/vnc`);
  log.info(`  Run script: POST http://localhost:${PROXY_PORT}/run`);
  log.info('');
  log.info('Browsers spawn on-demand per API key (tenant).');
  log.info('');
  log.info('Connect with Playwright:');
  log.info(`  const browser = await chromium.connectOverCDP('http://localhost:${PROXY_PORT}?apiKey=...');`);
  log.info('');
}

function getHealthInfo(): HealthInfo {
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
function shutdown(signal: string): void {
  log.info(`Received ${signal}, shutting down...`);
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
  log.error('Failed to start:', err);
  process.exit(1);
});
