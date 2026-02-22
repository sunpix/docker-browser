/**
 * CDP WebSocket Interceptor
 * Sits between the client WebSocket and the browser's CDP WebSocket.
 * Intercepts "FrontBrowser.*" methods, handles them server-side,
 * filters CDP Target domain events/responses per tenant,
 * and forwards all standard CDP traffic transparently.
 */

import { WebSocket, WebSocketServer } from 'ws';
import { getContent } from './contentExtractor.js';
import { getTenantContextIds, isTenantContext, registerContext } from './sessionManager.js';
import { createLogger } from './logger.js';
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';

const log = createLogger('CDP');
const INTERNAL_TIMEOUT_MS = 15000;

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type SendCommand = (method: string, params: any, sessionId?: string) => Promise<any>;

export function createInterceptor(getBrowserWsBase: (tenantId: string) => string) {
  const wss = new WebSocketServer({ noServer: true });

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, tenantId: string): void {
    const base = getBrowserWsBase(tenantId);
    const reqPath = req.url!.replace(/\?.*$/, '');
    const browserWsUrl = base + reqPath;

    const browserWs = new WebSocket(browserWsUrl, { headers: { host: '127.0.0.1' } });

    const onBrowserError = (err: Error) => {
      log.error('Browser WS connect error:', err.message);
      socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      socket.destroy();
    };
    browserWs.on('error', onBrowserError);

    browserWs.on('open', () => {
      browserWs.removeListener('error', onBrowserError);
      wss.handleUpgrade(req, socket, head, (clientWs) => {
        wireUp(clientWs, browserWs, tenantId);
      });
    });
  }

  return { handleUpgrade };
}

function wireUp(clientWs: WebSocket, browserWs: WebSocket, tenantId: string): void {
  const pendingInternal = new Map<number, PendingRequest>();
  let nextInternalId = -1;
  const nextId = () => nextInternalId--;
  const send: SendCommand = (method, params, sessionId) =>
    sendCdpCommand(browserWs, method, params, sessionId, pendingInternal, nextId);

  const targetOwnership = new Map<string, string>();
  const pendingTargetRequests = new Map<number, string>();

  clientWs.on('message', async (data: Buffer | string, isBinary: boolean) => {
    const str = isBinary ? data : data.toString();
    let msg: any;
    try {
      msg = JSON.parse(str as string);
    } catch {
      if (browserWs.readyState === WebSocket.OPEN) browserWs.send(data, { binary: isBinary });
      return;
    }

    if (msg.method && msg.method.startsWith('FrontBrowser.')) {
      try {
        const result = await handleCustomMethod(msg, send);
        const resp: any = { id: msg.id, result };
        if (msg.sessionId) resp.sessionId = msg.sessionId;
        clientWs.send(JSON.stringify(resp));
      } catch (err: any) {
        const resp: any = { id: msg.id, error: { code: -32000, message: err.message } };
        if (msg.sessionId) resp.sessionId = msg.sessionId;
        clientWs.send(JSON.stringify(resp));
      }
      return;
    }

    if (tenantId && msg.method) {
      const filtered = filterOutgoingMessage(msg, tenantId, pendingTargetRequests, clientWs);
      if (filtered === false) return;
    }

    if (browserWs.readyState === WebSocket.OPEN) browserWs.send(data, { binary: isBinary });
  });

  browserWs.on('message', (data: Buffer | string, isBinary: boolean) => {
    const str = isBinary ? data : data.toString();
    let msg: any;
    try {
      msg = JSON.parse(str as string);
    } catch {
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
      return;
    }

    if (msg.id !== undefined && pendingInternal.has(msg.id)) {
      const pending = pendingInternal.get(msg.id)!;
      pendingInternal.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (tenantId && msg.id !== undefined && pendingTargetRequests.has(msg.id)) {
      const method = pendingTargetRequests.get(msg.id)!;
      pendingTargetRequests.delete(msg.id);
      const filtered = filterResponse(msg, method, tenantId, targetOwnership);
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(filtered));
      return;
    }

    if (tenantId && msg.method) {
      const shouldForward = filterIncomingEvent(msg, tenantId, targetOwnership);
      if (!shouldForward) return;
    }

    if (clientWs.readyState === WebSocket.OPEN) clientWs.send(data, { binary: isBinary });
  });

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

function filterOutgoingMessage(msg: any, tenantId: string, pendingTargetRequests: Map<number, string>, clientWs: WebSocket): boolean | void {
  switch (msg.method) {
    case 'Target.getTargets':
    case 'Target.getBrowserContexts':
      if (msg.id !== undefined) pendingTargetRequests.set(msg.id, msg.method);
      return true;

    case 'Target.createBrowserContext':
      if (msg.id !== undefined) pendingTargetRequests.set(msg.id, msg.method);
      return true;

    case 'Target.disposeBrowserContext': {
      const ctxId = msg.params?.browserContextId;
      if (ctxId && !isTenantContext(tenantId, ctxId)) {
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

    case 'Target.attachToTarget':
      return true;
  }

  return true;
}

function filterResponse(msg: any, method: string, tenantId: string, targetOwnership: Map<string, string>): any {
  if (msg.error) return msg;

  switch (method) {
    case 'Target.getTargets': {
      if (msg.result?.targetInfos) {
        const tenantCtxIds = getTenantContextIds(tenantId);
        msg.result.targetInfos = msg.result.targetInfos.filter((info: any) => {
          if (info.type === 'browser') return true;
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
        msg.result.browserContextIds = msg.result.browserContextIds.filter((id: string) =>
          tenantCtxIds.has(id)
        );
      }
      break;
    }

    case 'Target.createBrowserContext': {
      const newCtxId = msg.result?.browserContextId;
      if (newCtxId) {
        registerContext(tenantId, newCtxId);
      }
      break;
    }
  }

  return msg;
}

function filterIncomingEvent(msg: any, tenantId: string, targetOwnership: Map<string, string>): boolean {
  switch (msg.method) {
    case 'Target.targetCreated':
    case 'Target.targetInfoChanged': {
      const info = msg.params?.targetInfo;
      if (!info) return true;
      if (info.type === 'browser') return true;
      if (info.browserContextId && isTenantContext(tenantId, info.browserContextId)) {
        targetOwnership.set(info.targetId, info.browserContextId);
        return true;
      }
      return false;
    }

    case 'Target.targetDestroyed': {
      const targetId = msg.params?.targetId;
      if (!targetId) return true;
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

function sendCdpCommand(browserWs: WebSocket, method: string, params: any, sessionId: string | undefined, pendingInternal: Map<number, PendingRequest>, nextId: () => number): Promise<any> {
  return new Promise((resolve, reject) => {
    const id = nextId();
    const msg: any = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;

    const timer = setTimeout(() => {
      pendingInternal.delete(id);
      reject(new Error(`CDP command ${method} timed out after ${INTERNAL_TIMEOUT_MS}ms`));
    }, INTERNAL_TIMEOUT_MS);

    pendingInternal.set(id, { resolve, reject, timer });
    browserWs.send(JSON.stringify(msg));
  });
}

async function handleCustomMethod(msg: any, send: SendCommand): Promise<any> {
  const { method, params = {}, sessionId } = msg;
  const sendWithSession: SendCommand = (m, p) => send(m, p, sessionId);

  switch (method) {
    case 'FrontBrowser.getContent':
      return handleGetContent(params, sendWithSession);
    default:
      throw new Error(`Unknown method: ${method}`);
  }
}

async function handleGetContent(params: any, send: SendCommand): Promise<any> {
  const { format = 'markdown', scope = 'article' } = params;

  const evalResult = await send('Runtime.evaluate', {
    expression: `JSON.stringify({ html: document.documentElement.outerHTML, url: location.href, title: document.title })`,
    returnByValue: true,
  });

  if (evalResult.exceptionDetails) {
    throw new Error(`Runtime.evaluate failed: ${evalResult.exceptionDetails.text}`);
  }

  const { html, url, title } = JSON.parse(evalResult.result.value);

  const pageAdapter = {
    content: async () => html,
    url: () => url,
    title: async () => title,
  };

  const result = await getContent(pageAdapter, { scope, format });

  return {
    content: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
    format, scope, url, title,
  };
}
