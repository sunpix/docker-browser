/**
 * CDP WebSocket Interceptor
 * Sits between the client WebSocket and the browser's CDP WebSocket.
 * Intercepts "FrontBrowser.*" methods, handles them server-side,
 * filters CDP Target domain events/responses per tenant,
 * and forwards all standard CDP traffic transparently.
 */

import { WebSocket, WebSocketServer } from 'ws';
import { getContent } from './contentExtractor.mjs';
import { getTenantContextIds, isTenantContext, registerContext } from './sessionManager.mjs';

const INTERNAL_TIMEOUT_MS = 15000;

/**
 * Create a CDP interceptor that handles WebSocket upgrades.
 * @param {(tenantId: string) => string} getBrowserWsBase - returns the browser's CDP base URL for a tenant (e.g. ws://127.0.0.1:9223)
 * @returns {{ handleUpgrade: (req, socket, head, tenantId) => void }}
 */
export function createInterceptor(getBrowserWsBase) {
  const wss = new WebSocketServer({ noServer: true });

  function handleUpgrade(req, socket, head, tenantId) {
    const base = getBrowserWsBase(tenantId);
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
        wireUp(clientWs, browserWs, tenantId);
      });
    });
  }

  return { handleUpgrade };
}

/**
 * Wire up bidirectional message forwarding with FrontBrowser.* interception
 * and per-tenant Target domain filtering.
 */
function wireUp(clientWs, browserWs, tenantId) {
  // Track pending internal CDP requests (sent by us to browser on behalf of FrontBrowser.* handlers)
  const pendingInternal = new Map(); // id → { resolve, reject, timer }
  let nextInternalId = -1;
  const nextId = () => nextInternalId--;
  const send = (method, params, sessionId) =>
    sendCdpCommand(browserWs, method, params, sessionId, pendingInternal, nextId);

  // Per-connection state for tenant filtering
  /** @type {Map<string, string>} targetId → browserContextId */
  const targetOwnership = new Map();
  /** @type {Map<number, string>} requestId → methodName — requests needing response filtering */
  const pendingTargetRequests = new Map();

  // Client → Browser (with interception + tenant filtering)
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

    // FrontBrowser.* custom methods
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
      return;
    }

    // Tenant-aware Target domain filtering on outgoing requests
    if (tenantId && msg.method) {
      const filtered = filterOutgoingMessage(msg, tenantId, pendingTargetRequests, clientWs);
      if (filtered === false) return; // message was blocked or handled
    }

    // Standard CDP — forward to browser preserving frame type
    if (browserWs.readyState === WebSocket.OPEN) browserWs.send(data, { binary: isBinary });
  });

  // Browser → Client (filter out internal responses + tenant filtering)
  browserWs.on('message', (data, isBinary) => {
    const str = isBinary ? data : data.toString();
    let msg;
    try {
      msg = JSON.parse(str);
    } catch {
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
      return;
    }

    // Handle internal responses
    if (msg.id !== undefined && pendingInternal.has(msg.id)) {
      const pending = pendingInternal.get(msg.id);
      pendingInternal.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Filter responses to pending Target domain requests
    if (tenantId && msg.id !== undefined && pendingTargetRequests.has(msg.id)) {
      const method = pendingTargetRequests.get(msg.id);
      pendingTargetRequests.delete(msg.id);
      const filtered = filterResponse(msg, method, tenantId, targetOwnership);
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(filtered));
      return;
    }

    // Filter Target domain events
    if (tenantId && msg.method) {
      const shouldForward = filterIncomingEvent(msg, tenantId, targetOwnership);
      if (!shouldForward) return;
    }

    if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
  });

  // Cleanup on close
  clientWs.on('close', () => {
    if (browserWs.readyState === WebSocket.OPEN) browserWs.close();
    for (const [, p] of pendingInternal) {
      clearTimeout(p.timer);
      p.reject(new Error('Client disconnected'));
    }
    pendingInternal.clear();
    targetOwnership.clear();
    pendingTargetRequests.clear();
  });

  browserWs.on('close', () => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
  });

  clientWs.on('error', () => browserWs.close());
  browserWs.on('error', () => clientWs.close());
}

/**
 * Filter outgoing (client → browser) Target domain messages.
 * Returns false if the message was blocked/handled, true to forward normally.
 */
function filterOutgoingMessage(msg, tenantId, pendingTargetRequests, clientWs) {
  switch (msg.method) {
    case 'Target.getTargets':
    case 'Target.getBrowserContexts':
      // Mark for response filtering
      if (msg.id !== undefined) pendingTargetRequests.set(msg.id, msg.method);
      return true;

    case 'Target.createBrowserContext':
      // Mark for response filtering (we need to register the new context)
      if (msg.id !== undefined) pendingTargetRequests.set(msg.id, msg.method);
      return true;

    case 'Target.disposeBrowserContext': {
      // Validate ownership
      const ctxId = msg.params?.browserContextId;
      if (ctxId && !isTenantContext(tenantId, ctxId)) {
        // Reject — not this tenant's context
        if (msg.id !== undefined) {
          clientWs.send(JSON.stringify({
            id: msg.id,
            error: { code: -32000, message: 'Access denied: browser context does not belong to this tenant' },
          }));
        }
        return false;
      }
      return true;
    }

    case 'Target.attachToTarget': {
      // We could validate targetId ownership here, but target discovery
      // is already filtered, so this is defense-in-depth.
      // Let it through — the browser will handle invalid targetIds.
      return true;
    }
  }

  return true;
}

/**
 * Filter responses to Target domain requests.
 */
function filterResponse(msg, method, tenantId, targetOwnership) {
  if (msg.error) return msg; // pass through errors

  switch (method) {
    case 'Target.getTargets': {
      if (msg.result?.targetInfos) {
        const tenantCtxIds = getTenantContextIds(tenantId);
        msg.result.targetInfos = msg.result.targetInfos.filter(info => {
          // Always include the browser target itself
          if (info.type === 'browser') return true;
          // Include targets whose browserContextId belongs to this tenant
          if (info.browserContextId && tenantCtxIds.has(info.browserContextId)) {
            targetOwnership.set(info.targetId, info.browserContextId);
            return true;
          }
          return false;
        });
      }
      break;
    }

    case 'Target.getBrowserContexts': {
      if (msg.result?.browserContextIds) {
        const tenantCtxIds = getTenantContextIds(tenantId);
        msg.result.browserContextIds = msg.result.browserContextIds.filter(id =>
          tenantCtxIds.has(id)
        );
      }
      break;
    }

    case 'Target.createBrowserContext': {
      // Register the newly created context for this tenant
      const newCtxId = msg.result?.browserContextId;
      if (newCtxId) {
        registerContext(tenantId, newCtxId);
      }
      break;
    }
  }

  return msg;
}

/**
 * Filter incoming (browser → client) Target domain events.
 * Returns true if the event should be forwarded, false to suppress.
 */
function filterIncomingEvent(msg, tenantId, targetOwnership) {
  switch (msg.method) {
    case 'Target.targetCreated':
    case 'Target.targetInfoChanged': {
      const info = msg.params?.targetInfo;
      if (!info) return true;
      // Always forward browser-type targets
      if (info.type === 'browser') return true;
      // Check if target's context belongs to this tenant
      if (info.browserContextId && isTenantContext(tenantId, info.browserContextId)) {
        targetOwnership.set(info.targetId, info.browserContextId);
        return true;
      }
      return false;
    }

    case 'Target.targetDestroyed': {
      const targetId = msg.params?.targetId;
      if (!targetId) return true;
      // Only forward if this target was in our ownership cache
      if (targetOwnership.has(targetId)) {
        targetOwnership.delete(targetId);
        return true;
      }
      return false;
    }

    case 'Target.targetCrashed': {
      const targetId = msg.params?.targetId;
      if (!targetId) return true;
      if (targetOwnership.has(targetId)) {
        targetOwnership.delete(targetId);
        return true;
      }
      return false;
    }
  }

  return true;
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
