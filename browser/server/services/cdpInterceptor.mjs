/**
 * CDP WebSocket Interceptor
 * Sits between the client WebSocket and the browser's CDP WebSocket.
 * Intercepts "FrontBrowser.*" methods, handles them server-side,
 * and forwards all standard CDP traffic transparently.
 */

import { WebSocket, WebSocketServer } from 'ws';
import { getContent } from './contentExtractor.mjs';

const INTERNAL_TIMEOUT_MS = 15000;

/**
 * Create a CDP interceptor that handles WebSocket upgrades.
 * @param {() => string} getBrowserWsBase - returns the browser's CDP base URL (e.g. ws://127.0.0.1:9222)
 * @returns {{ handleUpgrade: (req, socket, head) => void }}
 */
export function createInterceptor(getBrowserWsBase) {
  const wss = new WebSocketServer({ noServer: true });

  function handleUpgrade(req, socket, head) {
    const base = getBrowserWsBase();
    // Forward the client's request path to the browser (e.g. /devtools/browser/UUID)
    const reqPath = req.url.replace(/\?.*$/, ''); // strip query params (apiKey etc.)
    const browserWsUrl = base + reqPath;

    // Connect to browser CDP first — reject upgrade if browser is unreachable
    const browserWs = new WebSocket(browserWsUrl, { headers: { host: '127.0.0.1' } });

    const onBrowserError = (err) => {
      console.error('[CDP Interceptor] Browser WS connect error:', err.message);
      socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      socket.destroy();
    };
    browserWs.on('error', onBrowserError);

    browserWs.on('open', () => {
      // Remove the pre-connect error handler — wireUp sets its own
      browserWs.removeListener('error', onBrowserError);
      // Browser connected — complete the client upgrade handshake
      wss.handleUpgrade(req, socket, head, (clientWs) => {
        wireUp(clientWs, browserWs);
      });
    });
  }

  return { handleUpgrade };
}

/**
 * Wire up bidirectional message forwarding with FrontBrowser.* interception.
 */
function wireUp(clientWs, browserWs) {
  // Track pending internal CDP requests (sent by us to browser on behalf of FrontBrowser.* handlers)
  const pendingInternal = new Map(); // id → { resolve, reject, timer }
  let nextInternalId = -1;
  const nextId = () => nextInternalId--;
  const send = (method, params, sessionId) =>
    sendCdpCommand(browserWs, method, params, sessionId, pendingInternal, nextId);

  // Client → Browser (with interception)
  clientWs.on('message', async (data, isBinary) => {
    const str = isBinary ? data : data.toString();
    let msg;
    try {
      msg = JSON.parse(str);
    } catch {
      // Not JSON — forward raw preserving frame type
      if (browserWs.readyState === WebSocket.OPEN) browserWs.send(data, { binary: isBinary });
      return;
    }

    if (msg.method && msg.method.startsWith('FrontBrowser.')) {
      try {
        const result = await handleCustomMethod(msg, send);
        const resp = { id: msg.id, result };
        if (msg.sessionId) resp.sessionId = msg.sessionId;
        clientWs.send(JSON.stringify(resp));
      } catch (err) {
        const resp = { id: msg.id, error: { code: -32000, message: err.message } };
        if (msg.sessionId) resp.sessionId = msg.sessionId;
        clientWs.send(JSON.stringify(resp));
      }
    } else {
      // Standard CDP — forward to browser preserving frame type
      if (browserWs.readyState === WebSocket.OPEN) browserWs.send(data, { binary: isBinary });
    }
  });

  // Browser → Client (filter out internal responses)
  browserWs.on('message', (data, isBinary) => {
    // Fast path: no pending internal requests → forward raw without parsing
    if (pendingInternal.size === 0) {
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
      return;
    }

    const str = isBinary ? data : data.toString();
    let msg;
    try {
      msg = JSON.parse(str);
    } catch {
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
      return;
    }

    if (msg.id !== undefined && pendingInternal.has(msg.id)) {
      const pending = pendingInternal.get(msg.id);
      pendingInternal.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        pending.resolve(msg.result);
      }
    } else {
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
    }
  });

  // Cleanup on close
  clientWs.on('close', () => {
    if (browserWs.readyState === WebSocket.OPEN) browserWs.close();
    for (const [, p] of pendingInternal) {
      clearTimeout(p.timer);
      p.reject(new Error('Client disconnected'));
    }
    pendingInternal.clear();
  });

  browserWs.on('close', () => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
  });

  clientWs.on('error', () => browserWs.close());
  browserWs.on('error', () => clientWs.close());
}

/**
 * Send a CDP command to the browser and await the response.
 */
function sendCdpCommand(browserWs, method, params, sessionId, pendingInternal, nextId) {
  return new Promise((resolve, reject) => {
    const id = nextId();
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;

    const timer = setTimeout(() => {
      pendingInternal.delete(id);
      reject(new Error(`CDP command ${method} timed out after ${INTERNAL_TIMEOUT_MS}ms`));
    }, INTERNAL_TIMEOUT_MS);

    pendingInternal.set(id, { resolve, reject, timer });
    browserWs.send(JSON.stringify(msg));
  });
}

/**
 * Dispatch a FrontBrowser.* method to the appropriate handler.
 */
async function handleCustomMethod(msg, send) {
  const { method, params = {}, sessionId } = msg;
  const sendWithSession = (m, p) => send(m, p, sessionId);

  switch (method) {
    case 'FrontBrowser.getContent':
      return handleGetContent(params, sendWithSession);
    default:
      throw new Error(`Unknown method: ${method}`);
  }
}

/**
 * FrontBrowser.getContent — extract page content via CDP Runtime.evaluate + contentExtractor.
 */
async function handleGetContent(params, send) {
  const { format = 'markdown', scope = 'article' } = params;

  const evalResult = await send('Runtime.evaluate', {
    expression: `JSON.stringify({ html: document.documentElement.outerHTML, url: location.href, title: document.title })`,
    returnByValue: true,
  });

  if (evalResult.exceptionDetails) {
    throw new Error(`Runtime.evaluate failed: ${evalResult.exceptionDetails.text}`);
  }

  const { html, url, title } = JSON.parse(evalResult.result.value);

  // Lightweight page adapter matching contentExtractor's interface
  const pageAdapter = {
    content: async () => html,
    url: () => url,
    title: async () => title,
  };

  const result = await getContent(pageAdapter, { scope, format });

  return {
    content: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
    format,
    scope,
    url,
    title,
  };
}
