/**
 * VNC & CDP WebSocket Proxy
 * Routes VNC WebSocket connections to the correct internal websockify instance
 * Routes CDP WebSocket connections to browser DevTools Protocol endpoints
 */

import http from 'http';
import httpProxy from 'http-proxy';
import { parse } from 'url';
import { getVncSession, listVncSessions } from './vncLifecycle.mjs';
import { getBrowser } from './browserManager.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const proxy = httpProxy.createProxyServer({
  ws: true,
  changeOrigin: true
});

let proxyServer = null;

/**
 * Start the VNC proxy server
 * @param {number} port - Port to listen on (default: 9950)
 */
export function startVncProxy(port = 9950) {
  if (proxyServer) {
    console.warn('VNC proxy already running');
    return;
  }

  proxyServer = http.createServer((req, res) => {
    const { pathname } = parse(req.url);

    // Route: /vnc → List of available VNC sessions
    if (pathname === '/vnc' || pathname === '/vnc/') {
      return serveVncList(res);
    }

    // Route: /vnc/:browserId → Browser-specific VNC viewer
    const match = pathname.match(/^\/vnc\/([^\/]+)\/?$/);
    if (match) {
      const browserId = match[1];
      const session = getVncSession(browserId);

      if (session) {
        return serveNoVncHtml(res, session.noVncPort, `Browser VNC - ${browserId}`);
      } else {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        return res.end(`
          <h1>Browser Not Found</h1>
          <p>No VNC session found for browser: ${browserId}</p>
          <a href="/vnc">← Back to VNC list</a>
        `);
      }
    }

    // 404 for unknown paths
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found\nTry /vnc to see available VNC sessions');
  });

  // Handle WebSocket upgrade for VNC and CDP connections
  proxyServer.on('upgrade', (req, socket, head) => {
    const { pathname } = parse(req.url);

    // Browser-specific CDP WebSocket (e.g., /cdp/my-browser)
    const cdpMatch = pathname.match(/^\/cdp\/([^\/]+)/);
    if (cdpMatch) {
      const browserId = cdpMatch[1];
      const browserInfo = getBrowser(browserId);

      if (browserInfo) {
        try {
          const cdpUrl = browserInfo.browser.wsEndpoint();
          // Parse CDP URL: ws://127.0.0.1:43873/devtools/browser/...
          const cdpUrlObj = new URL(cdpUrl);
          const targetUrl = `ws://${cdpUrlObj.host}${cdpUrlObj.pathname}`;

          console.log(`Proxying CDP WebSocket ${pathname} → ${targetUrl}`);

          proxy.ws(req, socket, head, {
            target: targetUrl,
            ws: true
          }, (err) => {
            if (err) {
              console.error('CDP WebSocket proxy error:', err);
              socket.destroy();
            }
          });
          return;
        } catch (err) {
          console.error(`Failed to proxy CDP for ${browserId}:`, err);
          socket.destroy();
          return;
        }
      } else {
        console.warn(`No browser found for CDP WebSocket ${pathname}`);
        socket.destroy();
        return;
      }
    }

    // Browser-specific VNC WebSocket
    const vncMatch = pathname.match(/^\/vnc\/([^\/]+)\//);
    if (vncMatch) {
      const browserId = vncMatch[1];
      const session = getVncSession(browserId);

      if (session) {
        const targetPort = session.noVncPort;
        console.log(`Proxying VNC WebSocket ${pathname} → 127.0.0.1:${targetPort}`);

        proxy.ws(req, socket, head, {
          target: `ws://127.0.0.1:${targetPort}`
        }, (err) => {
          if (err) {
            console.error('VNC WebSocket proxy error:', err);
            socket.destroy();
          }
        });
        return;
      }
    }

    console.warn(`No target found for WebSocket ${pathname}`);
    socket.destroy();
  });

  // Handle proxy errors
  proxy.on('error', (err, req, res) => {
    console.error('Proxy error:', err);
    if (res && res.writeHead) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Bad Gateway - VNC backend unavailable');
    }
  });

  proxyServer.listen(port, () => {
    console.log(`✓ VNC Proxy listening on port ${port}`);
    console.log(`  VNC List: http://localhost:${port}/vnc`);
  });
}

/**
 * Stop the VNC proxy server
 */
export function stopVncProxy() {
  if (proxyServer) {
    proxyServer.close(() => {
      console.log('VNC proxy stopped');
    });
    proxyServer = null;
  }
}

/**
 * Serve the noVNC HTML client
 */
function serveNoVncHtml(res, targetPort, title) {
  const html = `<!DOCTYPE html>
<html>
<head>
  <title>${title}</title>
  <meta charset="utf-8">
  <style>
    body {
      margin: 0;
      padding: 0;
      background-color: #1a1a1a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    #header {
      background: #2d2d2d;
      color: #fff;
      padding: 10px 20px;
      border-bottom: 1px solid #444;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    #header h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 500;
    }
    #header a {
      color: #5dadec;
      text-decoration: none;
      font-size: 14px;
    }
    #header a:hover {
      text-decoration: underline;
    }
    #screen {
      position: absolute;
      top: 50px;
      left: 0;
      right: 0;
      bottom: 0;
    }
    #status {
      position: fixed;
      top: 15px;
      right: 20px;
      background: #5dadec;
      color: white;
      padding: 5px 12px;
      border-radius: 4px;
      font-size: 12px;
    }
    #status.connected { background: #4caf50; }
    #status.disconnected { background: #f44336; }
  </style>
</head>
<body>
  <div id="header">
    <h1>${title}</h1>
  </div>
  <div id="status">Connecting...</div>
  <div id="screen"></div>

  <script type="module">
    // Import noVNC from CDN (more reliable than local copy)
    import RFB from 'https://cdn.jsdelivr.net/npm/@novnc/novnc@1.4.0/core/rfb.js';

    const status = document.getElementById('status');

    try {
      // Get WebSocket URL based on current path
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsPath = window.location.pathname.replace(/\\/?$/, '/websockify');
      const wsUrl = wsProto + '//' + window.location.host + wsPath;

      console.log('Connecting to:', wsUrl);

      const rfb = new RFB(
        document.getElementById('screen'),
        wsUrl
      );

      // Configure RFB
      rfb.scaleViewport = true;
      rfb.resizeSession = true;
      rfb.qualityLevel = 6;
      rfb.compressionLevel = 2;

      // Event handlers
      rfb.addEventListener('connect', () => {
        status.textContent = 'Connected';
        status.className = 'connected';
        console.log('Connected to VNC server');
      });

      rfb.addEventListener('disconnect', (e) => {
        status.textContent = 'Disconnected';
        status.className = 'disconnected';
        console.log('Disconnected:', e.detail.clean ? 'clean' : 'unclean');
      });

      rfb.addEventListener('credentialsrequired', () => {
        status.textContent = 'Credentials Required';
        const password = prompt('VNC Password:');
        if (password) {
          rfb.sendCredentials({ password });
        }
      });

      rfb.addEventListener('securityfailure', (e) => {
        status.textContent = 'Security Failure';
        console.error('Security failure:', e.detail);
        alert('Security failure: ' + e.detail.status);
      });

    } catch (err) {
      console.error('Error initializing VNC:', err);
      status.textContent = 'Error: ' + err.message;
      status.className = 'disconnected';
    }
  </script>
</body>
</html>`;

  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}

/**
 * Serve the VNC session list
 */
function serveVncList(res) {
  const sessions = listVncSessions();

  const html = `<!DOCTYPE html>
<html>
<head>
  <title>Available VNC Sessions</title>
  <meta charset="utf-8">
  <style>
    body {
      margin: 0;
      padding: 20px;
      background-color: #1a1a1a;
      color: #fff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    h1 {
      margin-bottom: 30px;
      font-weight: 500;
    }
    .session-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 20px;
      max-width: 1200px;
    }
    .session-card {
      background: #2d2d2d;
      border: 1px solid #444;
      border-radius: 8px;
      padding: 20px;
      transition: transform 0.2s, border-color 0.2s;
    }
    .session-card:hover {
      transform: translateY(-2px);
      border-color: #5dadec;
    }
    .session-card h3 {
      margin: 0 0 10px 0;
      color: #5dadec;
      font-size: 16px;
    }
    .session-card .info {
      font-size: 13px;
      color: #aaa;
      margin: 5px 0;
    }
    .session-card a {
      display: inline-block;
      margin-top: 15px;
      padding: 8px 16px;
      background: #5dadec;
      color: white;
      text-decoration: none;
      border-radius: 4px;
      font-size: 14px;
    }
    .session-card a:hover {
      background: #4a9dd6;
    }
    .global-session {
      border-color: #4caf50;
    }
    .global-session h3 {
      color: #4caf50;
    }
    .empty {
      text-align: center;
      padding: 60px 20px;
      color: #666;
    }
  </style>
</head>
<body>
  <h1>🖥️ Available VNC Sessions</h1>

  <div class="session-grid">
    ${sessions.length === 0 ?
      '<div class="empty">No browser VNC sessions active<br>Create a browser with <code>enableVnc: true</code></div>' :
      sessions.map(s => `
        <div class="session-card">
          <h3>🌐 ${s.browserId}</h3>
          <div class="info">Display: :${s.displayNumber}</div>
          <div class="info">VNC Port: ${s.vncPort}</div>
          <div class="info">noVNC Port: ${s.noVncPort}</div>
          <a href="/vnc/${s.browserId}">Open VNC →</a>
        </div>
      `).join('')
    }
  </div>
</body>
</html>`;

  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}
