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
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(-10px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .fade-in {
      animation: fadeIn 0.3s ease;
    }
  </style>
</head>
<body class="m-0 p-0 overflow-hidden">
  <!-- Status Overlay - Only shown when not connected -->
  <div id="status" class="hidden fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg text-sm font-medium shadow-xl border fade-in">
    <span id="statusText">Connecting...</span>
  </div>

  <!-- Full Screen VNC Viewer -->
  <div id="screen" class="fixed inset-0 w-full h-full"></div>

  <script type="module">
    // Import noVNC from CDN
    import RFB from 'https://cdn.jsdelivr.net/npm/@novnc/novnc@1.4.0/core/rfb.js';

    const statusEl = document.getElementById('status');
    const statusText = document.getElementById('statusText');

    function showStatus(message, type = 'connecting') {
      statusText.textContent = message;
      statusEl.classList.remove('hidden');

      // Apply styling based on type
      statusEl.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg text-sm font-medium shadow-xl border fade-in';

      if (type === 'connected') {
        statusEl.classList.add('bg-emerald-500', 'text-white', 'border-emerald-600');
      } else if (type === 'disconnected' || type === 'error') {
        statusEl.classList.add('bg-red-500', 'text-white', 'border-red-600');
      } else {
        statusEl.classList.add('bg-zinc-900', 'text-white', 'border-zinc-700');
      }
    }

    function hideStatus() {
      statusEl.classList.add('hidden');
    }

    try {
      // Show initial connecting status
      showStatus('Connecting to VNC...', 'connecting');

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

      // Set the background of the VNC viewer]
      rfb.background = '#f4f4f5';

      // Event handlers
      rfb.addEventListener('connect', () => {
        console.log('Connected to VNC server');
        showStatus('Connected', 'connected');

        // Hide status after 2 seconds when connected
        setTimeout(() => {
          hideStatus();
        }, 2000);
      });

      rfb.addEventListener('disconnect', (e) => {
        console.log('Disconnected:', e.detail.clean ? 'clean' : 'unclean');
        showStatus('Disconnected from VNC', 'disconnected');
      });

      rfb.addEventListener('credentialsrequired', () => {
        showStatus('Credentials Required', 'connecting');
        const password = prompt('VNC Password:');
        if (password) {
          rfb.sendCredentials({ password });
        }
      });

      rfb.addEventListener('securityfailure', (e) => {
        console.error('Security failure:', e.detail);
        showStatus('Security Failure: ' + e.detail.status, 'error');
      });

      // Clipboard synchronization - VNC to host
      rfb.addEventListener('clipboard', async (e) => {
        const text = e.detail.text;
        console.log('Clipboard received from VNC:', text);

        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            console.log('Clipboard synced to host successfully');
          } else {
            console.warn('Clipboard API not available');
          }
        } catch (err) {
          console.error('Failed to write to clipboard:', err);
        }
      });

      // Clipboard synchronization - Host to VNC
      let lastClipboardText = '';

      // Function to read host clipboard and send to VNC
      async function syncHostClipboardToVNC() {
        try {
          if (navigator.clipboard && navigator.clipboard.readText) {
            const text = await navigator.clipboard.readText();

            // Only send if clipboard content has changed
            if (text && text !== lastClipboardText) {
              rfb.clipboardPasteFrom(text);
              lastClipboardText = text;
              console.log('Clipboard synced from host to VNC');
            }
          }
        } catch (err) {
          // Permission denied or clipboard API not available
          console.debug('Could not read clipboard:', err.message);
        }
      }

      // Sync clipboard when the window gains focus
      window.addEventListener('focus', syncHostClipboardToVNC);

      // Also sync on click (user interaction often precedes paste)
      document.getElementById('screen').addEventListener('click', syncHostClipboardToVNC);

      // Listen for paste events (Ctrl+V, Cmd+V)
      document.addEventListener('paste', (e) => {
        const text = e.clipboardData?.getData('text/plain');
        if (text) {
          rfb.clipboardPasteFrom(text);
          lastClipboardText = text;
          console.log('Paste event: clipboard synced from host to VNC');
        }
      });

    } catch (err) {
      console.error('Error initializing VNC:', err);
      showStatus('Error: ' + err.message, 'error');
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
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="font-sans antialiased bg-white text-zinc-950">
  <div class="max-w-screen-xl mx-auto p-6">
    <h1 class="text-3xl font-semibold tracking-tight mb-8">🖥️ Available VNC Sessions</h1>

    ${sessions.length === 0 ?
      '<div class="text-center py-20 text-zinc-600"><div class="text-5xl mb-4 opacity-20">○</div><div class="text-lg font-semibold mb-2 text-zinc-950">No browser VNC sessions active</div><div>Create a browser with <code class="px-2 py-1 bg-zinc-100 rounded text-sm font-mono">enableVnc: true</code></div></div>' :
      `<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        ${sessions.map(s => `
          <div class="bg-white border border-zinc-200 rounded-lg p-5 transition-all hover:border-zinc-950 hover:shadow-sm">
            <h3 class="text-base font-semibold text-zinc-950 mb-3 tracking-tight">🌐 ${s.browserId}</h3>
            <div class="space-y-1.5 text-sm text-zinc-600 mb-4">
              <div class="flex items-center gap-2">
                <span class="font-medium">Display:</span>
                <span class="font-mono text-xs text-zinc-950">:${s.displayNumber}</span>
              </div>
              <div class="flex items-center gap-2">
                <span class="font-medium">VNC Port:</span>
                <span class="font-mono text-xs text-zinc-950">${s.vncPort}</span>
              </div>
              <div class="flex items-center gap-2">
                <span class="font-medium">noVNC Port:</span>
                <span class="font-mono text-xs text-zinc-950">${s.noVncPort}</span>
              </div>
            </div>
            <a href="/vnc/${s.browserId}" class="inline-block px-4 py-2 bg-zinc-950 text-white text-sm font-medium rounded-lg hover:opacity-90 transition-opacity">
              Open VNC →
            </a>
          </div>
        `).join('')}
      </div>`
    }
  </div>
</body>
</html>`;

  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(html);
}
