/**
 * Content Route Handlers
 * /get/content, /screenshot
 */

import { getPage } from '../services/sessionManager.js';
import { getContent } from '../services/contentExtractor.js';
import { getEnrichedSnapshot } from '../services/snapshotBuilder.js';
import { getSessionId, getVpnConfig } from './helpers.js';
import type { IncomingMessage, ServerResponse } from 'http';
import type { RouteContext, SnapshotOptions } from '../services/types.js';

export async function handleGetContent(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const format = ctx.url.searchParams.get('format') || 'markdown';
    const scope = ctx.url.searchParams.get('scope') || 'article';
    const targetUrl = ctx.url.searchParams.get('url');
    const sessionId = getSessionId(ctx.url);
    const vpnConfig = getVpnConfig(ctx.url);

    const page = await getPage(ctx.tenantId, sessionId, { vpn: vpnConfig || undefined });

    if (targetUrl) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }

    if (format === 'atree') {
      let rootSelector: string | undefined;
      if (scope !== 'article' && scope !== 'full') {
        rootSelector = scope;
      } else if (scope === 'article') {
        rootSelector = 'main, article, [role="main"]';
      }
      const mode = (ctx.url.searchParams.get('mode') as SnapshotOptions['mode']) || undefined;
      const maxCharsParam = ctx.url.searchParams.get('maxChars');
      const maxChars = maxCharsParam ? parseInt(maxCharsParam, 10) : undefined;

      const { snapshot, meta } = await getEnrichedSnapshot(page, { rootSelector, mode, maxChars });
      const title = await page.title();
      meta.title = title;

      const header = `# ${title}\n# ${meta.url}\n# viewport: ${meta.viewport.width}x${meta.viewport.height} | scroll: ${meta.scroll.x},${meta.scroll.y} | mode: ${meta.mode}`;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`${header}\n\n${snapshot}`);
      return;
    }

    const element = ctx.url.searchParams.get('element') || undefined;
    const result = await getContent(page, { scope, format, element });

    const contentTypes: Record<string, string> = {
      html: 'text/html; charset=utf-8',
      shtml: 'text/html; charset=utf-8',
      json: 'application/json',
      links: 'text/yaml; charset=utf-8',
      markdown: 'text/markdown; charset=utf-8',
    };
    res.writeHead(200, { 'Content-Type': contentTypes[format] || contentTypes.markdown });
    res.end(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}

export async function handleScreenshot(req: IncomingMessage, res: ServerResponse, ctx: RouteContext): Promise<void> {
  try {
    const sessionId = getSessionId(ctx.url);
    const vpnConfig = getVpnConfig(ctx.url);
    const targetUrl = ctx.url.searchParams.get('url');
    const fullPage = ctx.url.searchParams.get('fullPage') === 'true';
    const format = ctx.url.searchParams.get('format') === 'jpeg' ? 'jpeg' : 'png';
    const quality = format === 'jpeg' ? Math.min(100, Math.max(0, parseInt(ctx.url.searchParams.get('quality') || '') || 80)) : undefined;
    const selector = ctx.url.searchParams.get('selector');

    const page = await getPage(ctx.tenantId, sessionId, { vpn: vpnConfig || undefined });

    if (targetUrl) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }

    let buffer: Buffer;
    if (selector) {
      const element = await page.$(selector);
      if (!element) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Element not found: ${selector}` }));
        return;
      }
      buffer = await element.screenshot({ type: format, quality });
    } else {
      buffer = await page.screenshot({ type: format, quality, fullPage });
    }

    res.writeHead(200, { 'Content-Type': `image/${format}` });
    res.end(buffer);
  } catch (err: any) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
}
