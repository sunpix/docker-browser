/**
 * CDP Auth Proxy
 * HTTP + WebSocket proxy that validates API key before forwarding to the browser's CDP endpoint.
 * Also serves dashboard, VNC viewer, and script execution.
 * Supports multi-tenant API key isolation via keyStore.
 */

import http from 'http';
import httpProxy from 'http-proxy';
import { URL } from 'url';
import { getCdpPort, isRunning } from './browserLauncher.mjs';
import { createInterceptor } from './cdpInterceptor.mjs';
import { runScript, DEMO_SCRIPTS } from './scriptRunner.mjs';
import { getEnrichedSnapshot } from './agentScraper.mjs';
import { runAgentTask, createAgentTask, getAgentTask, cancelAgentTask } from './agentScraper.mjs';
import { getContent } from './contentExtractor.mjs';
import { getPage, getOrCreateContext, listSessions, destroySession, focusSession } from './sessionManager.mjs';
import { initKeyStore, resolveKey, createKey, listKeys, revokeKey, deleteKey } from './keyStore.mjs';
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

function getCdpTarget() {
  return `http://127.0.0.1:${getCdpPort()}`;
}

/**
 * Extract session ID from request URL params or POST body.
 */
function getSessionId(url, body) {
  return url.searchParams.get('session') || body?.session || 'default';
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

function serveVnc(req, res) {
  const vncPort = process.env.NOVNC_PORT || 8080;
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
    const wsUrl = wsProto + '//' + location.hostname + ':' + (location.protocol === 'https:' ? '443' : '${vncPort}') + '/websockify';
    const rfb = new RFB(document.getElementById('screen'), wsUrl);
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
    rfb.qualityLevel = 6;
    rfb.compressionLevel = 2;
    rfb.background = '#18181b';
    rfb.addEventListener('connect', () => {
      status.className = 'connected';
      status.textContent = 'Connected';
      setTimeout(() => status.style.display = 'none', 2000);
    });
    rfb.addEventListener('disconnect', () => {
      status.className = 'disconnected';
      status.textContent = 'Disconnected';
    });
  </script>
</body>
</html>`;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}

/**
 * Read full request body as JSON.
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => data += chunk);
    req.on('end', () => {
      try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/**
 * Start the CDP proxy server.
 * @param {Function} getHealthInfo - callback returning health/status data
 */
export function startProxy(getHealthInfo) {
  // Initialize the key store (SQLite)
  initKeyStore();

  const proxy = httpProxy.createProxyServer({ ws: true, changeOrigin: true });

  proxy.on('error', (err, req, res) => {
    console.error('Proxy error:', err.message);
    if (res && res.writeHead) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Browser CDP not available' }));
    }
  });

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'X-API-Key, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');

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

    // VNC viewer
    if (path === '/vnc' || path === '/vnc/') {
      return serveVnc(req, res);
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
      try {
        const body = await readBody(req);
        const timeout = body.timeout || 30000;
        const sessionId = getSessionId(url, body);
        console.log(`Running script (${body.code?.length || 0} chars, timeout: ${timeout}ms, session: ${sessionId}, tenant: ${tenantId})...`);
        const result = await runScript(body.code, timeout, sessionId, tenantId);
        console.log(`Script finished in ${result.duration}ms${result.error ? ' (with error)' : ''}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Get page content — consolidated endpoint
    // ?format=markdown|html|json|atree (default: markdown)
    // ?scope=article|full (default: article)
    // ?url=https://... — navigate to URL before extracting
    // ?session=X — use session's page
    if (path === '/get/content' && req.method === 'GET') {
      try {
        const format = url.searchParams.get('format') || 'markdown';
        const scope = url.searchParams.get('scope') || 'article';
        const targetUrl = url.searchParams.get('url');
        const sessionId = getSessionId(url);

        const page = await getPage(tenantId, sessionId);

        // Navigate to URL if provided
        if (targetUrl) {
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }

        // Accessibility tree is handled separately (not in contentExtractor)
        if (format === 'atree') {
          const { snapshot, refMap } = await getEnrichedSnapshot(page);
          const pageUrl = page.url();
          const title = await page.title();
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end(`# ${title}\n# ${pageUrl}\n\n${snapshot}`);
        }

        const result = await getContent(page, { scope, format });

        // Set Content-Type based on format
        const contentTypes = {
          html: 'text/html; charset=utf-8',
          json: 'application/json',
          markdown: 'text/markdown; charset=utf-8',
        };
        res.writeHead(200, { 'Content-Type': contentTypes[format] || contentTypes.markdown });
        return res.end(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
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

    // Agent Scraper: Start async task
    if (path === '/agent' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (!body.prompt) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Missing "prompt" field' }));
        }
        if (!body.schema) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Missing "schema" field' }));
        }
        const timeout = body.timeout || 60000;
        const sessionId = getSessionId(url, body);
        const task = createAgentTask(body.prompt, body.schema, body.url);
        console.log(`[Agent] Task ${task.id}: "${body.prompt}" (timeout: ${timeout}ms, session: ${sessionId}, tenant: ${tenantId})`);

        // Run in background — don't await
        (async () => {
          let page, browser;
          try {
            const { context } = await getOrCreateContext(tenantId, sessionId);
            // Agent needs browser reference for spawning sub-agents
            const { ensureConnection } = await import('./sessionManager.mjs');
            browser = await ensureConnection();
            page = await context.newPage();
            if (body.url) {
              await page.goto(body.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
            }
            await runAgentTask(page, browser, body.prompt, body.schema, { timeout, taskId: task.id });
            console.log(`[Agent] Task ${task.id} finished in ${task.duration}ms${task.error ? ' (with error)' : ''}`);
          } catch (err) {
            task.status = 'failed';
            task.error = err.message;
            task.duration = Date.now() - task.startedAt;
            console.error(`[Agent] Task ${task.id} error: ${err.message}`);
          } finally {
            try { if (page) await page.close(); } catch {}
          }
        })();

        res.writeHead(202, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: task.id }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Agent Scraper: Poll task status / Cancel task
    const agentTaskMatch = path.match(/^\/agent\/(agent_[a-f0-9]+)$/);
    if (agentTaskMatch && req.method === 'GET') {
      const task = getAgentTask(agentTaskMatch[1]);
      if (!task) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Task not found' }));
      }
      // Cursor-based event polling: ?after=N returns events[N..] only
      const after = parseInt(url.searchParams.get('after'));
      const events = (!isNaN(after) && after > 0)
        ? task.events.slice(after)
        : task.events;

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        id: task.id,
        status: task.status,
        prompt: task.prompt,
        url: task.url,
        events,
        eventCount: task.events.length,
        result: task.result,
        error: task.error,
        totalTokens: task.totalTokens || 0,
        duration: task.duration,
        startedAt: task.startedAt,
      }));
    }

    if (agentTaskMatch && req.method === 'DELETE') {
      const ok = cancelAgentTask(agentTaskMatch[1]);
      if (!ok) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Task not found or not running' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }

    // CDP JSON endpoints — Playwright/Puppeteer use these for browser discovery
    // Rewrite internal ws://127.0.0.1:9222 URLs to point back through this proxy
    if (path.startsWith('/json')) {
      try {
        const cdpRes = await fetch(`${getCdpTarget()}${path}`);
        const body = await cdpRes.text();
        // Rewrite internal WebSocket URLs to point through the proxy
        const wsProto = req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        // Include API key in WS URL so Playwright can authenticate the follow-up connection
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
        wsEndpoint: info.wsEndpoint,
        activeConnections,
        browserRunning: isRunning(),
      }, null, 2));
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  // WebSocket upgrade — intercept FrontBrowser.* methods, proxy everything else
  const interceptor = createInterceptor(() => `ws://127.0.0.1:${getCdpPort()}`);

  server.on('upgrade', (req, socket, head) => {
    const { valid, tenantId } = resolveApiKey(req);
    if (!valid) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!isRunning()) {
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
  });

  server.listen(PROXY_PORT, () => {
    console.log(`CDP Proxy listening on port ${PROXY_PORT}`);
  });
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
      res.writeHead(500, { 'Content-Type': 'application/json' });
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
