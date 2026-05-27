/**
 * CDP Auth Proxy
 * HTTP + WebSocket proxy server with multi-tenant auth, CORS, security headers.
 * Routes requests to extracted handler modules.
 */

import http from 'http';
import net from 'net';
import { WebSocket, WebSocketServer } from 'ws';
import { createInterceptor } from './cdpInterceptor.js';
import { getOrCreateTenant, getTenant, isTenantRunning } from './tenantBrowser.js';
import { initKeyStore } from './keyStore.js';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Duplex } from 'stream';
import { config } from './config.js';
import type { HealthInfo } from './types.js';
import { createLogger } from './logger.js';

// Route handlers
import { resolveApiKey, validateAdminKey, applyRateLimit, getSessionId, getVpnConfig, getKeyInfo } from '../routes/helpers.js';
import { handleAdminRequest } from '../routes/admin.js';
import { handleVpnConfigs, handleVpnSlots, handleVpnStatus, handleVpnSwitch } from '../routes/vpn.js';
import { handleListSessions, handleFocusSession, handleDeleteSession } from '../routes/sessions.js';
import { handleRunScript, handleDemos, handleAiGenerate } from '../routes/scripts.js';
import { handleGetContent, handleScreenshot } from '../routes/content.js';
import { handleJsonProxy, handleCdpInfo } from '../routes/cdp.js';
import { handleAgentRun, handleAgentStream, handleAgentStatus, handleAgentAbort, handleAgentSteps, handleAgentTasks, handleAgentDeleteTask, handleAgentDeleteAll } from '../routes/agent.js';
import {
  handleScraperCreate, handleScraperList, handleScraperGet, handleScraperDelete,
  handleScraperRun, handleScraperHeal, handleScraperStrategy, handleScraperStrategyUpdate,
  handleScraperStrategyHistory, handleScraperRuns, handleAdminCacheStats, handleAdminCacheClear,
} from '../routes/scraper.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const log = createLogger('Proxy');
const PROXY_PORT = config.apiPort;

let server: http.Server | null = null;
let activeConnections = 0;

function serveDashboard(req: IncomingMessage, res: ServerResponse): void {
  try {
    const html = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Dashboard not available');
  }
}

function serveAdminPage(req: IncomingMessage, res: ServerResponse): void {
  try {
    const html = readFileSync(join(__dirname, '..', 'public', 'admin.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Admin page not available');
  }
}

function serveAgentPage(req: IncomingMessage, res: ServerResponse): void {
  try {
    const html = readFileSync(join(__dirname, '..', 'public', 'agent.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Agent page not available');
  }
}

function serveScraperPage(req: IncomingMessage, res: ServerResponse): void {
  try {
    const html = readFileSync(join(__dirname, '..', 'public', 'scraper.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Scraper page not available');
  }
}

function bridgeWsToTcp(ws: WebSocket, tcpPort: number): void {
  const tcp = net.connect(tcpPort, '127.0.0.1');

  tcp.on('connect', () => {
    tcp.on('data', (data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data, { binary: true });
      }
    });

    ws.on('message', (data) => {
      if (!tcp.destroyed) {
        tcp.write(data as Buffer);
      }
    });
  });

  tcp.on('error', (err) => {
    log.error(`TCP error: ${err.message}`);
    ws.close();
  });

  tcp.on('close', () => { ws.close(); });
  ws.on('close', () => { tcp.destroy(); });
  ws.on('error', () => { tcp.destroy(); });
}

function escapeJsString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/</g, '\\x3c').replace(/>/g, '\\x3e');
}

async function serveVncPage(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const apiKey = url.searchParams.get('apiKey') || (req.headers['x-api-key'] as string) || '';
  const escapedApiKey = escapeJsString(apiKey);

  const { tenantId } = resolveApiKey(req);
  let vncPassword = '';
  try {
    const vpnConfig = getVpnConfig(url);
    const slot = await getOrCreateTenant(tenantId!, { vpn: vpnConfig || undefined });
    vncPassword = escapeJsString(slot.vncPassword || '');
  } catch {}

  const html = `<!DOCTYPE html>
<html>
<head>
  <title>Browser VNC</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { overflow: hidden; background: #18181b; }
    #screen { position: fixed; inset: 0; width: 100%; height: 100%; }
    #status {
      display: none; position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
      z-index: 50; padding: 8px 16px; border-radius: 8px; font: 14px/1.4 system-ui, sans-serif;
      font-weight: 500; color: white; box-shadow: 0 4px 24px rgba(0,0,0,.3);
    }
    #status.connecting { display: block; background: #27272a; }
    #status.connected { display: block; background: #059669; }
    #status.disconnected { display: block; background: #dc2626; }
  </style>
</head>
<body>
  <div id="status" class="connecting">Connecting...</div>
  <div id="screen"></div>
  <script type="module">
    import RFB from 'https://cdn.jsdelivr.net/npm/@novnc/novnc@1.4.0/core/rfb.js';
    const status = document.getElementById('status');
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = wsProto + '//' + location.host + '/vnc/ws?apiKey=${escapedApiKey}';
    const rfb = new RFB(document.getElementById('screen'), wsUrl, {
      credentials: { password: '${vncPassword}' },
    });
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
    rfb.qualityLevel = 6;
    rfb.compressionLevel = 2;
    rfb.background = '#18181b';
    const MAX_RECONNECT = 10;
    let reconnectAttempts = parseInt(sessionStorage.getItem('vnc-reconn') || '0');
    rfb.addEventListener('connect', () => {
      reconnectAttempts = 0;
      sessionStorage.removeItem('vnc-reconn');
      status.className = 'connected';
      status.textContent = 'Connected';
      setTimeout(() => status.style.display = 'none', 2000);
    });
    rfb.addEventListener('disconnect', () => {
      if (reconnectAttempts >= MAX_RECONNECT) {
        sessionStorage.removeItem('vnc-reconn');
        status.className = 'disconnected';
        status.textContent = 'Disconnected — click to retry';
        status.style.cursor = 'pointer';
        status.onclick = () => { sessionStorage.removeItem('vnc-reconn'); location.reload(); };
        return;
      }
      reconnectAttempts++;
      sessionStorage.setItem('vnc-reconn', String(reconnectAttempts));
      const delay = Math.min(2000 * reconnectAttempts, 10000);
      status.className = 'disconnected';
      status.textContent = 'Reconnecting (' + reconnectAttempts + '/' + MAX_RECONNECT + ')...';
      setTimeout(() => location.reload(), delay);
    });

    const CLIP_MAX = 1024 * 1024;
    rfb.addEventListener('clipboard', (e) => {
      const text = e.detail?.text;
      if (!text || text.length > CLIP_MAX) return;
      try { navigator.clipboard.writeText(text).catch(() => {}); } catch {}
      try { if (window.parent !== window) window.parent.postMessage({ type: 'vnc-clipboard', text }, '*'); } catch {}
    });
    window.addEventListener('focus', () => {
      try {
        navigator.clipboard.readText().then((text) => {
          if (text && text.length <= CLIP_MAX) rfb.clipboardPasteFrom(text);
        }).catch(() => {});
      } catch {}
    });
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'vnc-clipboard-push' && typeof e.data.text === 'string') {
        if (e.data.text.length <= CLIP_MAX) rfb.clipboardPasteFrom(e.data.text);
      }
    });
  </script>
</body>
</html>`;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}

export function startProxy(getHealthInfo: () => HealthInfo): void {
  initKeyStore();

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const path = url.pathname;

    // CORS
    const origin = req.headers['origin'];
    if (origin && origin === config.apiUrl) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'X-API-Key, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    }

    // Security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Allow /vnc to be embedded in iframes on other domains (requires API key auth)
    if (!path.startsWith('/vnc')) {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    }
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-read=(self), clipboard-write=(self)');

    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    // Public routes
    if (path === '/health') {
      const info = getHealthInfo();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(info, null, 2));
      return;
    }
    if (path === '/admin' || path === '/admin/') return serveAdminPage(req, res);
    if (path === '/agent' || path === '/agent/') return serveAgentPage(req, res);
    if ((path === '/scraper' || path === '/scraper/') && req.method === 'GET' && !url.searchParams.has('json')) return serveScraperPage(req, res);
    if (path === '/' || path === '/index.html') return serveDashboard(req, res);

    // Admin routes
    if (path.startsWith('/admin/')) {
      if (!validateAdminKey(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized. Provide admin key via X-API-Key header.' }));
        return;
      }
      if (applyRateLimit(res, 'admin', config.rateLimits.admin)) return;
      return handleAdminRequest(req, res, url, path);
    }

    // Tenant auth
    const { valid, tenantId } = resolveApiKey(req);
    if (!valid || !tenantId) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized. Provide API key via X-API-Key header or ?apiKey= query param.' }));
      return;
    }

    const ctx = { url, tenantId };

    // Tenant routes
    if (path === '/me' && req.method === 'GET') {
      const rawKey = (req.headers['x-api-key'] as string) || url.searchParams.get('apiKey') || undefined;
      const info = getKeyInfo(rawKey);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tenantId, label: info?.label || tenantId, keyPrefix: info?.keyPrefix || '' }));
      return;
    }
    if (path === '/vnc' || path === '/vnc/') return serveVncPage(req, res, url);
    if (path === '/vpn/configs' && req.method === 'GET') return handleVpnConfigs(req, res);
    if (path === '/vpn/slots' && req.method === 'GET') return handleVpnSlots(req, res);
    if (path === '/vpn/status' && req.method === 'GET') return handleVpnStatus(req, res, ctx);
    if (path === '/vpn/switch' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/vpn/switch`, config.rateLimits.vpnSwitch)) return;
      return handleVpnSwitch(req, res, ctx);
    }
    if (path === '/sessions' && req.method === 'GET') return handleListSessions(req, res, ctx);

    const sessionMatch = path.match(/^\/sessions\/([^/]+)(?:\/([^/]+))?$/);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2];
      if (action === 'focus' && req.method === 'POST') return handleFocusSession(req, res, ctx, sessionId);
      if (!action && req.method === 'DELETE') return handleDeleteSession(req, res, ctx, sessionId);
    }

    // Agent routes
    if (path === '/agent/run' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/agent/run`, config.rateLimits.agentRun)) return;
      return handleAgentRun(req, res, ctx);
    }
    if (path === '/agent/tasks' && req.method === 'GET') {
      return handleAgentTasks(req, res, ctx);
    }
    if (path === '/agent/tasks' && req.method === 'DELETE') {
      return handleAgentDeleteAll(req, res, ctx);
    }
    const agentMatch = path.match(/^\/agent\/(stream|status|abort|steps)\/(.+)$/);
    if (agentMatch) {
      const [, action, agentTaskId] = agentMatch;
      if (action === 'stream' && req.method === 'GET') return handleAgentStream(req, res, ctx, agentTaskId);
      if (action === 'status' && req.method === 'GET') return handleAgentStatus(req, res, ctx, agentTaskId);
      if (action === 'abort' && req.method === 'POST') return handleAgentAbort(req, res, ctx, agentTaskId);
      if (action === 'steps' && req.method === 'GET') return handleAgentSteps(req, res, ctx, agentTaskId);
    }
    const agentDeleteMatch = path.match(/^\/agent\/tasks\/(.+)$/);
    if (agentDeleteMatch && req.method === 'DELETE') {
      return handleAgentDeleteTask(req, res, ctx, agentDeleteMatch[1]);
    }

    // Scraper routes
    if (path === '/scraper' && req.method === 'POST') {
      return handleScraperCreate(req, res, ctx);
    }
    if (path === '/scraper' && req.method === 'GET') {
      return handleScraperList(req, res, ctx);
    }
    const scraperIdMatch = path.match(/^\/scraper\/([^/]+)$/);
    if (scraperIdMatch) {
      const scraperId = scraperIdMatch[1];
      if (req.method === 'GET') return handleScraperGet(req, res, ctx, scraperId);
      if (req.method === 'DELETE') return handleScraperDelete(req, res, ctx, scraperId);
    }
    const scraperActionMatch = path.match(/^\/scraper\/([^/]+)\/(run|heal|strategy|runs)$/);
    if (scraperActionMatch) {
      const [, scraperId, action] = scraperActionMatch;
      if (action === 'run' && req.method === 'POST') return handleScraperRun(req, res, ctx, scraperId);
      if (action === 'heal' && req.method === 'POST') return handleScraperHeal(req, res, ctx, scraperId);
      if (action === 'strategy' && req.method === 'GET') return handleScraperStrategy(req, res, ctx, scraperId);
      if (action === 'strategy' && req.method === 'PUT') return handleScraperStrategyUpdate(req, res, ctx, scraperId);
      if (action === 'runs' && req.method === 'GET') return handleScraperRuns(req, res, ctx, scraperId);
    }
    const scraperHistoryMatch = path.match(/^\/scraper\/([^/]+)\/strategy\/history$/);
    if (scraperHistoryMatch && req.method === 'GET') {
      return handleScraperStrategyHistory(req, res, ctx, scraperHistoryMatch[1]);
    }

    if (path === '/run' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/run`, config.rateLimits.run)) return;
      return handleRunScript(req, res, ctx);
    }
    if (path === '/get/content' && req.method === 'GET') return handleGetContent(req, res, ctx);
    if (path === '/screenshot' && req.method === 'GET') return handleScreenshot(req, res, ctx);
    if (path === '/demos') return handleDemos(req, res);
    if (path === '/ai/generate' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/ai/generate`, config.rateLimits.aiGenerate)) return;
      return handleAiGenerate(req, res);
    }
    if (path.startsWith('/json')) return handleJsonProxy(req, res, ctx);
    if (path === '/cdp') return handleCdpInfo(req, res, getHealthInfo, activeConnections);

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  // WebSocket upgrade
  const interceptor = createInterceptor((tenantId) => {
    const slot = getTenant(tenantId);
    if (!slot) throw new Error(`No browser for tenant "${tenantId}"`);
    return `ws://127.0.0.1:${slot.cdpPort}`;
  });

  const vncWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const urlObj = new URL(req.url!, `http://${req.headers.host}`);
    const path = urlObj.pathname;

    const { valid, tenantId } = resolveApiKey(req);
    if (!valid || !tenantId) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    if (path === '/vnc/ws') {
      try {
        const vpnConfig = urlObj.searchParams.get('vpn') || null;
        const slot = await getOrCreateTenant(tenantId, { vpn: vpnConfig || undefined });
        vncWss.handleUpgrade(req, socket, head, (ws) => {
          log.info(`WebSocket bridge opened for tenant "${tenantId}" → VNC port ${slot.vncPort}`);
          bridgeWsToTcp(ws, slot.vncPort);
          ws.on('close', () => {
            log.info(`WebSocket bridge closed for tenant "${tenantId}"`);
          });
        });
      } catch (err: any) {
        log.error(`Failed to bridge for tenant "${tenantId}": ${err.message}`);
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
      }
      return;
    }

    try {
      const vpnConfig = urlObj.searchParams.get('vpn') || null;
      const slot = await getOrCreateTenant(tenantId, { vpn: vpnConfig || undefined });
      if (!isTenantRunning(tenantId)) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }

      activeConnections++;
      let decremented = false;
      log.info(`WebSocket connection opened (active: ${activeConnections}, tenant: ${tenantId})`);

      const onClose = () => {
        if (!decremented) {
          decremented = true;
          activeConnections = Math.max(0, activeConnections - 1);
          log.info(`WebSocket connection closed (active: ${activeConnections})`);
        }
      };

      socket.on('close', onClose);
      socket.on('error', onClose);

      interceptor.handleUpgrade(req, socket, head, tenantId);
    } catch (err: any) {
      log.error(`Failed to handle upgrade for tenant "${tenantId}": ${err.message}`);
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
    }
  });

  server.listen(PROXY_PORT, () => {
    log.info(`CDP Proxy listening on port ${PROXY_PORT}`);
  });
}

export function getActiveConnections(): number {
  return activeConnections;
}

export function stopProxy(): void {
  if (server) {
    server.close();
    server = null;
  }
}
