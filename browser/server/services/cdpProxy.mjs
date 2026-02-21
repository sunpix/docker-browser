/**
 * CDP Auth Proxy
 * HTTP + WebSocket proxy that validates API key before forwarding to the browser's CDP endpoint.
 * Also serves dashboard, VNC viewer, and script execution.
 */

import http from 'http';
import httpProxy from 'http-proxy';
import { URL } from 'url';
import { getCdpPort, isRunning } from './browserLauncher.mjs';
import { runScript, ensureConnection, DEMO_SCRIPTS } from './scriptRunner.mjs';
import { getEnrichedSnapshot } from './agentScraper.mjs';
import { runAiTask, createTask, getTask, cancelTask } from './aiAgent.mjs';
import { runAgentTask, createAgentTask, getAgentTask, cancelAgentTask } from './agentScraper.mjs';
import { clearAll as clearAiCache } from './aiCache.mjs';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const API_KEY = process.env.API_KEY;
const PROXY_PORT = parseInt(process.env.API_PORT) || 3000;

let server = null;
let activeConnections = 0;

function validateApiKey(req) {
  if (!API_KEY) return true;
  const apiKeyFromHeader = req.headers['x-api-key'];
  const url = new URL(req.url, `http://${req.headers.host}`);
  const apiKeyFromQuery = url.searchParams.get('apiKey');
  return apiKeyFromHeader === API_KEY || apiKeyFromQuery === API_KEY;
}

function getCdpTarget() {
  return `http://127.0.0.1:${getCdpPort()}`;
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

    // Everything else requires auth
    if (!validateApiKey(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Unauthorized. Provide API key via X-API-Key header or ?apiKey= query param.' }));
    }

    // Dashboard
    if (path === '/' || path === '/index.html') {
      return serveDashboard(req, res);
    }

    // VNC viewer
    if (path === '/vnc' || path === '/vnc/') {
      return serveVnc(req, res);
    }

    // Script execution endpoint
    if (path === '/run' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        const timeout = body.timeout || 30000;
        console.log(`Running script (${body.code?.length || 0} chars, timeout: ${timeout}ms)...`);
        const result = await runScript(body.code, timeout);
        console.log(`Script finished in ${result.duration}ms${result.error ? ' (with error)' : ''}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Get page content as HTML
    if (path === '/get/html' && req.method === 'GET') {
      try {
        const browser = await ensureConnection();
        const context = browser.contexts()[0];
        if (!context) throw new Error('No browser context available');
        const pages = context.pages();
        const page = pages[pages.length - 1] || await context.newPage();
        const html = await page.content();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Get page content as markdown
    if (path === '/get/markdown' && req.method === 'GET') {
      try {
        const browser = await ensureConnection();
        const context = browser.contexts()[0];
        if (!context) throw new Error('No browser context available');
        const pages = context.pages();
        const page = pages[pages.length - 1] || await context.newPage();
        const markdown = await page.evaluate(() => {
          function toMd(node, depth) {
            if (node.nodeType === 3) return node.textContent;
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (['script', 'style', 'noscript', 'svg', 'path'].includes(tag)) return '';
            if (node.getAttribute('aria-hidden') === 'true') return '';
            if (tag === 'br') return '\n';
            if (tag === 'hr') return '\n---\n';
            const kids = Array.from(node.childNodes).map(c => toMd(c, depth)).join('');
            if (!kids.trim()) return '';
            switch (tag) {
              case 'h1': return '\n# ' + kids.trim() + '\n';
              case 'h2': return '\n## ' + kids.trim() + '\n';
              case 'h3': return '\n### ' + kids.trim() + '\n';
              case 'h4': return '\n#### ' + kids.trim() + '\n';
              case 'h5': return '\n##### ' + kids.trim() + '\n';
              case 'h6': return '\n###### ' + kids.trim() + '\n';
              case 'p': return '\n' + kids.trim() + '\n';
              case 'a': {
                const href = node.getAttribute('href');
                return href ? '[' + kids.trim() + '](' + href + ')' : kids;
              }
              case 'img': {
                const alt = node.getAttribute('alt') || '';
                const src = node.getAttribute('src') || '';
                return '![' + alt + '](' + src + ')';
              }
              case 'strong': case 'b': return '**' + kids.trim() + '**';
              case 'em': case 'i': return '*' + kids.trim() + '*';
              case 'code': return '`' + kids.trim() + '`';
              case 'pre': return '\n```\n' + kids.trim() + '\n```\n';
              case 'blockquote': return '\n> ' + kids.trim().replace(/\n/g, '\n> ') + '\n';
              case 'ul': case 'ol': return '\n' + kids + '\n';
              case 'li': {
                const prefix = node.parentElement?.tagName === 'OL'
                  ? (Array.from(node.parentElement.children).indexOf(node) + 1) + '. '
                  : '- ';
                return prefix + kids.trim() + '\n';
              }
              case 'table': return '\n' + kids + '\n';
              case 'tr': return '| ' + Array.from(node.children).map(c => toMd(c, depth).trim()).join(' | ') + ' |\n';
              case 'th': case 'td': return kids.trim();
              case 'thead': {
                const headerRow = kids;
                const cols = node.querySelector('tr')?.children.length || 0;
                return headerRow + '| ' + Array(cols).fill('---').join(' | ') + ' |\n';
              }
              case 'div': case 'section': case 'article': case 'main': case 'aside': case 'nav': case 'header': case 'footer':
                return '\n' + kids + '\n';
              default: return kids;
            }
          }
          const raw = toMd(document.body, 0);
          return raw.replace(/\n{3,}/g, '\n\n').trim();
        });
        const pageUrl = page.url();
        const title = await page.title();
        const header = title ? `# ${title}\n\nURL: ${pageUrl}\n\n---\n\n` : '';
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        return res.end(header + markdown);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // Get accessibility tree
    if (path === '/get/atree' && req.method === 'GET') {
      try {
        const browser = await ensureConnection();
        const context = browser.contexts()[0];
        if (!context) throw new Error('No browser context available');
        const pages = context.pages();
        const page = pages[pages.length - 1] || await context.newPage();
        const { snapshot, refMap } = await getEnrichedSnapshot(page);
        const pageUrl = page.url();
        const title = await page.title();
        const format = url.searchParams.get('format');
        if (format === 'json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            url: pageUrl,
            title,
            tree: snapshot,
            refs: Object.fromEntries(refMap),
          }, null, 2));
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end(`# ${title}\n# ${pageUrl}\n\n${snapshot}`);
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

    // AI: Start async task
    if (path === '/ai' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (!body.instruction) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Missing "instruction" field' }));
        }
        const timeout = body.timeout || 60000;
        const task = createTask(body.instruction, body.url);
        console.log(`[AI] Task ${task.id}: "${body.instruction}" (timeout: ${timeout}ms)`);

        // Run in background — don't await
        (async () => {
          let browser, page;
          try {
            const { chromium } = await import('playwright-core');
            browser = await chromium.connectOverCDP(`http://127.0.0.1:${getCdpPort()}`, { timeout: 10000 });
            const context = browser.contexts()[0];
            if (!context) throw new Error('No browser context available');
            page = await context.newPage();
            if (body.url) {
              await page.goto(body.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
            }
            await runAiTask(page, body.instruction, { timeout, noCache: body.noCache, taskId: task.id });
            console.log(`[AI] Task ${task.id} finished in ${task.duration}ms (cached: ${task.cached})${task.error ? ' (with error)' : ''}`);
          } catch (err) {
            task.status = 'failed';
            task.error = err.message;
            task.duration = Date.now() - task.startedAt;
            console.error(`[AI] Task ${task.id} error: ${err.message}`);
          } finally {
            try { if (page) await page.close(); } catch {}
            try { if (browser) browser.close(); } catch {}
          }
        })();

        res.writeHead(202, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: task.id }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: err.message }));
      }
    }

    // AI: Poll task status
    const aiTaskMatch = path.match(/^\/ai\/(task_[a-f0-9]+)$/);
    if (aiTaskMatch && req.method === 'GET') {
      const task = getTask(aiTaskMatch[1]);
      if (!task) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Task not found' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const { _cancelled, ...publicTask } = task;
      return res.end(JSON.stringify(publicTask));
    }

    // AI: Cancel running task
    if (aiTaskMatch && req.method === 'DELETE') {
      const ok = cancelTask(aiTaskMatch[1]);
      if (!ok) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Task not found or not running' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }

    // Clear AI cache
    if (path === '/ai/cache' && req.method === 'DELETE') {
      clearAiCache();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, message: 'AI cache cleared' }));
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
        const task = createAgentTask(body.prompt, body.schema, body.url);
        console.log(`[Agent] Task ${task.id}: "${body.prompt}" (timeout: ${timeout}ms)`);

        // Run in background — don't await
        (async () => {
          let browser, page;
          try {
            const { chromium } = await import('playwright-core');
            browser = await chromium.connectOverCDP(`http://127.0.0.1:${getCdpPort()}`, { timeout: 10000 });
            const context = browser.contexts()[0];
            if (!context) throw new Error('No browser context available');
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
            try { if (browser) browser.close(); } catch {}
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

  // WebSocket upgrade — proxy to CDP
  server.on('upgrade', (req, socket, head) => {
    if (!validateApiKey(req)) {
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
    console.log(`WebSocket connection opened (active: ${activeConnections})`);

    socket.on('close', () => {
      activeConnections = Math.max(0, activeConnections - 1);
      console.log(`WebSocket connection closed (active: ${activeConnections})`);
    });

    proxy.ws(req, socket, head, {
      target: `ws://127.0.0.1:${getCdpPort()}`,
      ws: true,
    }, (err) => {
      console.error('WebSocket proxy error:', err.message);
      activeConnections = Math.max(0, activeConnections - 1);
      socket.destroy();
    });
  });

  server.listen(PROXY_PORT, () => {
    console.log(`CDP Proxy listening on port ${PROXY_PORT}`);
  });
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
