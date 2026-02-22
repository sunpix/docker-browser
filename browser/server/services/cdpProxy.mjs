/**
 * CDP Auth Proxy
 * HTTP + WebSocket proxy that validates API key before forwarding to the browser's CDP endpoint.
 * Also serves dashboard, VNC viewer, and script execution.
 * Supports multi-tenant API key isolation via keyStore.
 * Per-tenant browser routing: VNC, CDP, and JSON endpoints route to each tenant's browser.
 */

import http from 'http';
import net from 'net';
import { URL } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import { createInterceptor } from './cdpInterceptor.mjs';
import { runScript, DEMO_SCRIPTS } from './scriptRunner.mjs';
import { getContent, getEnrichedSnapshot } from './contentExtractor.mjs';
import { getPage, getOrCreateContext, listSessions, destroySession, focusSession, ensureConnection } from './sessionManager.mjs';
import { initKeyStore, resolveKey, getKeyInfo, createKey, listKeys, revokeKey, deleteKey } from './keyStore.mjs';
import { getOrCreateTenant, getTenant, isTenantRunning, getTenantsHealth, switchTenantVpn, destroyTenant, purgeTenant } from './tenantBrowser.mjs';
import { listConfigs as listVpnConfigs, listSlots as listVpnSlots, listSlotsWithTenants, reconnectSlot, reconfigSlot, findTenantBySlot, releaseSlot } from './vpnManager.mjs';
import { checkRate } from './rateLimiter.mjs';
import { generateScript } from './aiService.mjs';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROXY_PORT = parseInt(process.env.API_PORT) || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY;

let server = null;
let activeConnections = 0;

/**
 * Resolve API key from request, returning tenant info.
 * @param {http.IncomingMessage} req
 * @returns {{ valid: boolean, tenantId: string | null }}
 */
function resolveApiKey(req) {
  const apiKeyFromHeader = req.headers['x-api-key'];
  const url = new URL(req.url, `http://${req.headers.host}`);
  const apiKeyFromQuery = url.searchParams.get('apiKey');
  const rawKey = apiKeyFromHeader || apiKeyFromQuery;
  return resolveKey(rawKey);
}

/**
 * Validate admin key from request.
 * @param {http.IncomingMessage} req
 * @returns {boolean}
 */
function validateAdminKey(req) {
  if (!ADMIN_KEY) return false;
  const key = req.headers['x-api-key'];
  return key === ADMIN_KEY;
}

/**
 * Extract session ID from request URL params or POST body.
 */
function getSessionId(url, body) {
  return url.searchParams.get('session') || body?.session || 'default';
}

/**
 * Extract VPN config name from request URL params or POST body.
 */
function getVpnConfig(url, body) {
  return url.searchParams.get('vpn') || body?.vpn || null;
}

function serveDashboard(req, res) {
  try {
    const html = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Dashboard not available');
  }
}

function serveAdminPage(req, res) {
  try {
    const html = readFileSync(join(__dirname, '..', 'public', 'admin.html'), 'utf-8');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Admin page not available');
  }
}

const MAX_BODY_SIZE = 1024 * 1024; // 1MB

/**
 * Read full request body as JSON.
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/**
 * Apply rate limiting. Returns true if the request was rejected (429 sent).
 */
function applyRateLimit(res, key, opts) {
  const { allowed, remaining, retryAfterMs } = checkRate(key, opts);
  if (!allowed) {
    res.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Too many requests', retryAfterMs }));
    return true;
  }
  return false;
}

/**
 * Bridge a WebSocket connection to a TCP socket (websockify-style).
 * Used for VNC: client WebSocket ↔ x11vnc TCP.
 * @param {WebSocket} ws
 * @param {number} tcpPort
 */
function bridgeWsToTcp(ws, tcpPort) {
  const tcp = net.connect(tcpPort, '127.0.0.1');

  tcp.on('connect', () => {
    // TCP → WebSocket
    tcp.on('data', (data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data, { binary: true });
      }
    });

    // WebSocket → TCP
    ws.on('message', (data) => {
      if (!tcp.destroyed) {
        tcp.write(data);
      }
    });
  });

  tcp.on('error', (err) => {
    console.error(`[VNC Bridge] TCP error: ${err.message}`);
    ws.close();
  });

  tcp.on('close', () => {
    ws.close();
  });

  ws.on('close', () => {
    tcp.destroy();
  });

  ws.on('error', () => {
    tcp.destroy();
  });
}

/**
 * Start the CDP proxy server.
 * @param {Function} getHealthInfo - callback returning health/status data
 */
export function startProxy(getHealthInfo) {
  // Initialize the key store (SQLite)
  initKeyStore();

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;

    // CORS — only reflect origin if it matches API_URL
    const origin = req.headers['origin'];
    const allowedOrigin = process.env.API_URL || `http://localhost:${PROXY_PORT}`;
    if (origin && origin === allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'X-API-Key, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    }

    // Security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), clipboard-read=(self), clipboard-write=(self)');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    // Health endpoint — no auth required
    if (path === '/health') {
      const info = getHealthInfo();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(info, null, 2));
    }

    // Admin page — served without auth (JS handles auth via ADMIN_KEY)
    if (path === '/admin' || path === '/admin/') {
      return serveAdminPage(req, res);
    }

    // --- Admin API endpoints (protected by ADMIN_KEY) ---
    if (path.startsWith('/admin/')) {
      if (!validateAdminKey(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Unauthorized. Provide admin key via X-API-Key header.' }));
      }
      if (applyRateLimit(res, 'admin', { windowMs: 60000, max: 30 })) return;
      return handleAdminRequest(req, res, url, path);
    }

    // Dashboard — served without auth (JS handles auth via stored API key)
    if (path === '/' || path === '/index.html') {
      return serveDashboard(req, res);
    }

    // Everything else requires a tenant API key
    const { valid, tenantId } = resolveApiKey(req);
    if (!valid) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Unauthorized. Provide API key via X-API-Key header or ?apiKey= query param.' }));
    }

    // Current user info
    if (path === '/me' && req.method === 'GET') {
      const rawKey = req.headers['x-api-key'] || url.searchParams.get('apiKey');
      const info = getKeyInfo(rawKey);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ tenantId, label: info?.label || tenantId, keyPrefix: info?.keyPrefix || '' }));
    }

    // VNC viewer page — serves a self-contained noVNC page that connects via /vnc/ws
    if (path === '/vnc' || path === '/vnc/') {
      return serveVncPage(req, res, url);
    }

    // --- VPN endpoints ---

    // List available VPN configs
    if (path === '/vpn/configs' && req.method === 'GET') {
      try {
        const configs = await listVpnConfigs();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(configs));
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'VPN API not available', details: err.message }));
      }
    }

    // List active VPN slots
    if (path === '/vpn/slots' && req.method === 'GET') {
      try {
        const slots = await listVpnSlots();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(slots));
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'VPN API not available', details: err.message }));
      }
    }

    // Get VPN status for this tenant
    if (path === '/vpn/status' && req.method === 'GET') {
      const slot = getTenant(tenantId);
      const vpn = slot?.vpnSlot
        ? { config: slot.vpnSlot.config, socksProxy: slot.vpnSlot.socksProxy }
        : null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ vpn }));
    }

    // Switch VPN for this tenant
    if (path === '/vpn/switch' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/vpn/switch`, { windowMs: 60000, max: 5 })) return;
      try {
        const body = await readBody(req);
        const vpnConfig = body.config !== undefined ? body.config : null;
        const result = await switchTenantVpn(tenantId, vpnConfig);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        const status = err.message.includes('not found') ? 404 : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // --- Session management endpoints ---

    // List sessions (filtered by tenant)
    if (path === '/sessions' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(listSessions(tenantId)));
    }

    // Session actions: focus or destroy
    const sessionMatch = path.match(/^\/sessions\/([^/]+)(?:\/([^/]+))?$/);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const action = sessionMatch[2];

      // POST /sessions/:id/focus
      if (action === 'focus' && req.method === 'POST') {
        const ok = await focusSession(tenantId, sessionId);
        res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok }));
      }

      // DELETE /sessions/:id
      if (!action && req.method === 'DELETE') {
        const ok = await destroySession(tenantId, sessionId);
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok }));
      }
    }

    // Script execution endpoint
    if (path === '/run' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/run`, { windowMs: 60000, max: 20 })) return;
      try {
        const body = await readBody(req);
        const timeout = body.timeout || 30000;
        const sessionId = getSessionId(url, body);
        const vpnConfig = getVpnConfig(url, body);
        console.log(`Running script (${body.code?.length || 0} chars, timeout: ${timeout}ms, session: ${sessionId}, tenant: ${tenantId}${vpnConfig ? `, vpn: ${vpnConfig}` : ''})...`);
        const result = await runScript(body.code, timeout, sessionId, tenantId, { vpn: vpnConfig });
        console.log(`Script finished in ${result.duration}ms${result.error ? ' (with error)' : ''}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        const status = err.message === 'Request body too large' ? 413 : 400;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Get page content — consolidated endpoint
    if (path === '/get/content' && req.method === 'GET') {
      try {
        const format = url.searchParams.get('format') || 'markdown';
        const scope = url.searchParams.get('scope') || 'article';
        const targetUrl = url.searchParams.get('url');
        const sessionId = getSessionId(url);
        const vpnConfig = getVpnConfig(url);

        const page = await getPage(tenantId, sessionId, { vpn: vpnConfig });

        // Navigate to URL if provided
        if (targetUrl) {
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }

        // Accessibility tree is handled separately (not in contentExtractor)
        if (format === 'atree') {
          let rootSelector;
          if (scope !== 'article' && scope !== 'full') {
            // CSS selector scope
            rootSelector = scope;
          } else if (scope === 'article') {
            rootSelector = 'main, article, [role="main"]';
          }
          // scope === 'full' → no rootSelector, full tree
          const { snapshot, refMap } = await getEnrichedSnapshot(page, { rootSelector });
          const pageUrl = page.url();
          const title = await page.title();
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end(`# ${title}\n# ${pageUrl}\n\n${snapshot}`);
        }

        const element = url.searchParams.get('element') || undefined;
        const result = await getContent(page, { scope, format, element });

        // Set Content-Type based on format
        const contentTypes = {
          html: 'text/html; charset=utf-8',
          shtml: 'text/html; charset=utf-8',
          json: 'application/json',
          links: 'application/json',
          markdown: 'text/markdown; charset=utf-8',
        };
        res.writeHead(200, { 'Content-Type': contentTypes[format] || contentTypes.markdown });
        return res.end(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Screenshot endpoint
    if (path === '/screenshot' && req.method === 'GET') {
      try {
        const sessionId = getSessionId(url);
        const vpnConfig = getVpnConfig(url);
        const targetUrl = url.searchParams.get('url');
        const fullPage = url.searchParams.get('fullPage') === 'true';
        const format = url.searchParams.get('format') === 'jpeg' ? 'jpeg' : 'png';
        const quality = format === 'jpeg' ? Math.min(100, Math.max(0, parseInt(url.searchParams.get('quality')) || 80)) : undefined;
        const selector = url.searchParams.get('selector');

        const page = await getPage(tenantId, sessionId, { vpn: vpnConfig });

        if (targetUrl) {
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }

        let buffer;
        if (selector) {
          const element = await page.$(selector);
          if (!element) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: `Element not found: ${selector}` }));
          }
          buffer = await element.screenshot({ type: format, quality });
        } else {
          buffer = await page.screenshot({ type: format, quality, fullPage });
        }

        res.writeHead(200, { 'Content-Type': `image/${format}` });
        return res.end(buffer);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Get demo scripts
    if (path === '/demos') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(DEMO_SCRIPTS));
    }

    // AI script generation
    if (path === '/ai/generate' && req.method === 'POST') {
      if (applyRateLimit(res, `${tenantId}:/ai/generate`, { windowMs: 60000, max: 10 })) return;
      try {
        const body = await readBody(req);
        if (!body.prompt || typeof body.prompt !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Missing "prompt" field' }));
        }
        const code = await generateScript(body.prompt, body.currentCode);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code }));
      } catch (err) {
        const status = err.message === 'OPENAI_API_KEY not configured' ? 503
          : err.message === 'Request body too large' ? 413 : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // CDP JSON endpoints — route to tenant's browser for discovery
    if (path.startsWith('/json')) {
      try {
        const vpnConfig = getVpnConfig(url);
        const slot = await getOrCreateTenant(tenantId, { vpn: vpnConfig });
        const cdpRes = await fetch(`http://127.0.0.1:${slot.cdpPort}${path}`);
        const body = await cdpRes.text();
        // Rewrite internal WebSocket URLs to point through the proxy
        const wsProto = req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        const apiKey = url.searchParams.get('apiKey') || req.headers['x-api-key'];
        const qsParam = apiKey ? `?apiKey=${apiKey}` : '';
        const rewritten = body.replace(
          /ws:\/\/127\.0\.0\.1:\d+([^"]*)/g,
          `${wsProto}://${host}$1${qsParam}`
        );
        res.writeHead(cdpRes.status, { 'Content-Type': cdpRes.headers.get('content-type') || 'application/json' });
        return res.end(rewritten);
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'CDP not available' }));
      }
    }

    // CDP browser endpoint info
    if (path === '/cdp') {
      const info = getHealthInfo();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        activeConnections,
        tenants: info.tenants,
      }, null, 2));
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  // WebSocket upgrade handler
  const interceptor = createInterceptor((tenantId) => {
    const slot = getTenant(tenantId);
    if (!slot) throw new Error(`No browser for tenant "${tenantId}"`);
    return `ws://127.0.0.1:${slot.cdpPort}`;
  });

  const vncWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    const urlObj = new URL(req.url, `http://${req.headers.host}`);
    const path = urlObj.pathname;

    const { valid, tenantId } = resolveApiKey(req);
    if (!valid) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    // VNC WebSocket bridge — /vnc/ws
    if (path === '/vnc/ws') {
      try {
        const vpnConfig = urlObj.searchParams.get('vpn') || null;
        const slot = await getOrCreateTenant(tenantId, { vpn: vpnConfig });
        vncWss.handleUpgrade(req, socket, head, (ws) => {
          console.log(`[VNC] WebSocket bridge opened for tenant "${tenantId}" → VNC port ${slot.vncPort}`);
          bridgeWsToTcp(ws, slot.vncPort);
          ws.on('close', () => {
            console.log(`[VNC] WebSocket bridge closed for tenant "${tenantId}"`);
          });
        });
      } catch (err) {
        console.error(`[VNC] Failed to bridge for tenant "${tenantId}":`, err.message);
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
      }
      return;
    }

    // CDP WebSocket — ensure tenant browser exists
    try {
      const vpnConfig = urlObj.searchParams.get('vpn') || null;
      const slot = await getOrCreateTenant(tenantId, { vpn: vpnConfig });
      if (!isTenantRunning(tenantId)) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }

      activeConnections++;
      console.log(`WebSocket connection opened (active: ${activeConnections}, tenant: ${tenantId})`);

      socket.on('close', () => {
        activeConnections = Math.max(0, activeConnections - 1);
        console.log(`WebSocket connection closed (active: ${activeConnections})`);
      });

      interceptor.handleUpgrade(req, socket, head, tenantId);
    } catch (err) {
      console.error(`[CDP] Failed to handle upgrade for tenant "${tenantId}":`, err.message);
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
    }
  });

  server.listen(PROXY_PORT, () => {
    console.log(`CDP Proxy listening on port ${PROXY_PORT}`);
  });
}

/**
 * Escape a string for safe interpolation into a JS string literal.
 */
function escapeJsString(s) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/</g, '\\x3c').replace(/>/g, '\\x3e');
}

/**
 * Serve VNC viewer page that connects via WebSocket through the main proxy.
 */
async function serveVncPage(req, res, url) {
  const apiKey = url.searchParams.get('apiKey') || req.headers['x-api-key'] || '';
  const escapedApiKey = escapeJsString(apiKey);

  // Resolve tenant to get VNC password
  const { tenantId } = resolveApiKey(req);
  let vncPassword = '';
  try {
    const vpnConfig = getVpnConfig(url);
    const slot = await getOrCreateTenant(tenantId, { vpn: vpnConfig });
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

    // --- Clipboard sync ---
    const CLIP_MAX = 1024 * 1024; // 1MB cap

    // VNC → Host: when text is copied inside the VNC session
    rfb.addEventListener('clipboard', (e) => {
      const text = e.detail?.text;
      if (!text || text.length > CLIP_MAX) return;
      try {
        navigator.clipboard.writeText(text).catch(() => {});
      } catch {}
      // Fallback: notify parent frame via postMessage
      try {
        if (window.parent !== window) {
          window.parent.postMessage({ type: 'vnc-clipboard', text }, '*');
        }
      } catch {}
    });

    // Host → VNC: push host clipboard into VNC when window gets focus
    window.addEventListener('focus', () => {
      try {
        navigator.clipboard.readText().then((text) => {
          if (text && text.length <= CLIP_MAX) {
            rfb.clipboardPasteFrom(text);
          }
        }).catch(() => {});
      } catch {}
    });

    // Accept clipboard pushes from parent frame
    window.addEventListener('message', (e) => {
      if (e.data?.type === 'vnc-clipboard-push' && typeof e.data.text === 'string') {
        const text = e.data.text;
        if (text.length <= CLIP_MAX) {
          rfb.clipboardPasteFrom(text);
        }
      }
    });
  </script>
</body>
</html>`;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}

/**
 * Handle admin API requests.
 */
async function handleAdminRequest(req, res, url, path) {
  // GET /admin/keys — list all keys
  if (path === '/admin/keys' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(listKeys()));
  }

  // POST /admin/keys — create a new key
  if (path === '/admin/keys' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      if (!body.label) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Missing "label" field' }));
      }
      const key = createKey(body.label);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(key));
    } catch (err) {
      const status = err.message === 'Request body too large' ? 413 : 500;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // DELETE /admin/keys/:id — revoke a key (or permanently delete with ?permanent=true)
  const keyMatch = path.match(/^\/admin\/keys\/([^/]+)$/);
  if (keyMatch && req.method === 'DELETE') {
    const id = decodeURIComponent(keyMatch[1]);
    const permanent = url.searchParams.get('permanent') === 'true';
    const ok = permanent ? deleteKey(id) : revokeKey(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok }));
  }

  // DELETE /admin/tenants/:id — destroy a tenant's browser
  const tenantMatch = path.match(/^\/admin\/tenants\/([^/]+)$/);
  if (tenantMatch && req.method === 'DELETE') {
    const tenantId = decodeURIComponent(tenantMatch[1]);
    try {
      await destroyTenant(tenantId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // DELETE /admin/tenants/:id/purge — destroy browser + delete all stored data
  const purgeMatch = path.match(/^\/admin\/tenants\/([^/]+)\/purge$/);
  if (purgeMatch && req.method === 'DELETE') {
    const tenantId = decodeURIComponent(purgeMatch[1]);
    try {
      await purgeTenant(tenantId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // GET /admin/vpn/slots — list VPN slots with tenant assignments
  if (path === '/admin/vpn/slots' && req.method === 'GET') {
    try {
      const slots = await listSlotsWithTenants();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(slots));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([]));
    }
  }

  // POST /admin/vpn/slots/:id/reconnect — reconnect a VPN slot
  const vpnReconnectMatch = path.match(/^\/admin\/vpn\/slots\/(\d+)\/reconnect$/);
  if (vpnReconnectMatch && req.method === 'POST') {
    const slotId = parseInt(vpnReconnectMatch[1]);
    try {
      await reconnectSlot(slotId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // POST /admin/vpn/slots/:id/switch?config=name — change VPN endpoint config
  const vpnSwitchMatch = path.match(/^\/admin\/vpn\/slots\/(\d+)\/switch$/);
  if (vpnSwitchMatch && req.method === 'POST') {
    const slotId = parseInt(vpnSwitchMatch[1]);
    const config = url.searchParams.get('config');
    if (!config) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Missing config parameter' }));
    }
    // Find tenant using this slot
    const tenantId = findTenantBySlot(slotId);
    if (!tenantId) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'No tenant found for this slot' }));
    }
    try {
      await reconfigSlot(tenantId, config);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, config }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // DELETE /admin/vpn/slots/:id — disconnect/destroy a VPN slot
  const vpnDeleteMatch = path.match(/^\/admin\/vpn\/slots\/(\d+)$/);
  if (vpnDeleteMatch && req.method === 'DELETE') {
    const slotId = parseInt(vpnDeleteMatch[1]);
    try {
      const tenantId = findTenantBySlot(slotId);
      if (tenantId) {
        await releaseSlot(tenantId);
      } else {
        // Orphaned slot — call VPN API directly
        await new Promise((resolve, reject) => {
          const vpnReq = http.request(`http://127.0.0.1:${process.env.VPN_API_PORT || 9980}/slots/${slotId}`, { method: 'DELETE' }, (vpnRes) => {
            let body = '';
            vpnRes.on('data', d => body += d);
            vpnRes.on('end', () => vpnRes.statusCode < 400 ? resolve(body) : reject(new Error(body)));
          });
          vpnReq.on('error', reject);
          vpnReq.end();
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }

  // GET /admin/vpn/configs — list available VPN configs
  if (path === '/admin/vpn/configs' && req.method === 'GET') {
    try {
      const configs = await listVpnConfigs();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(configs));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([]));
    }
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

export function getActiveConnections() {
  return activeConnections;
}

export function stopProxy() {
  if (server) {
    server.close();
    server = null;
  }
}
