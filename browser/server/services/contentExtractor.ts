/**
 * Content Extractor
 * Shared module for extracting page content as markdown, HTML, or JSON.
 * Used by both the /get/content endpoint and the script runner.
 */

import { NodeHtmlMarkdown } from 'node-html-markdown';
import { Defuddle } from 'defuddle/node';
import { JSDOM } from 'jsdom';
import type { ContentOptions, EnrichedSnapshotResult } from './types.js';

interface PageLike {
  content(): Promise<string>;
  url(): string;
  title(): Promise<string>;
  evaluate?(fn: any, ...args: any[]): Promise<any>;
  context?(): any;
}

const TABLE_TRANSLATORS: Record<string, any> = {
  'table': { prefix: '\n', postfix: '\n' },
  'thead': {},
  'tbody': {},
  'tfoot': {},
  'tr': { postfix: '\n', surroundingNewlines: false },
  'td': { postfix: ' ', surroundingNewlines: false },
  'th': { postfix: ' ', surroundingNewlines: false },
};

export function htmlToMarkdown(html: string): string {
  return NodeHtmlMarkdown.translate(html, { maxConsecutiveNewlines: 2 }, TABLE_TRANSLATORS);
}

export function resolveMarkdownUrls(markdown: string, baseUrl: string): string {
  if (!markdown || !baseUrl) return markdown;
  return markdown.replace(/(!?\[[^\]]*\]\()([^)]+)(\))/g, (match, prefix, url, suffix) => {
    const trimmed = url.trim();
    try {
      const abs = /^https?:\/\//i.test(trimmed) ? trimmed : new URL(trimmed, baseUrl).href;
      return prefix + cleanUrl(abs) + suffix;
    } catch {
      return match;
    }
  });
}

function htmlTablesToText(text: string): string {
  if (!/<table[\s>]/i.test(text)) return text;

  let result = '';
  let pos = 0;
  const lower = text.toLowerCase();

  while (pos < text.length) {
    const start = lower.indexOf('<table', pos);
    if (start === -1) { result += text.slice(pos); break; }

    result += text.slice(pos, start);

    let depth = 1;
    let sp = lower.indexOf('>', start) + 1;
    while (depth > 0 && sp < text.length) {
      const nOpen = lower.indexOf('<table', sp);
      const nClose = lower.indexOf('</table>', sp);
      if (nClose === -1) { sp = text.length; break; }
      if (nOpen !== -1 && nOpen < nClose) {
        depth++;
        sp = lower.indexOf('>', nOpen) + 1;
      } else {
        depth--;
        sp = nClose + 8;
      }
    }

    const tableHtml = text.slice(start, sp);
    const md = NodeHtmlMarkdown.translate(tableHtml, {}, TABLE_TRANSLATORS).trim();
    if (md) result += '\n' + md + '\n';
    pos = sp;
  }

  return result;
}

const BLOCK_TAGS = new Set([
  'html', 'head', 'body', 'div', 'section', 'article', 'main', 'aside', 'nav',
  'header', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'form', 'fieldset', 'details', 'summary', 'figure', 'figcaption',
  'dl', 'dt', 'dd', 'pre', 'hr', 'br',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'col']);

function prettifyHtml(html: string): string {
  if (!html) return html;
  const tokens = html.match(/<[^>]+>|[^<]+/g);
  if (!tokens) return html;
  const lines: string[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.startsWith('</')) {
      const tag = token.match(/^<\/(\w+)/)?.[1]?.toLowerCase();
      if (tag && BLOCK_TAGS.has(tag)) depth = Math.max(0, depth - 1);
      lines.push('  '.repeat(depth) + token.trim());
    } else if (token.startsWith('<')) {
      const tag = token.match(/^<(\w+)/)?.[1]?.toLowerCase();
      const isBlock = tag && BLOCK_TAGS.has(tag);
      const isVoid = tag && VOID_TAGS.has(tag);
      lines.push('  '.repeat(depth) + token.trim());
      if (isBlock && !isVoid && !token.endsWith('/>')) depth++;
    } else {
      const text = token.trim();
      if (text) lines.push('  '.repeat(depth) + text);
    }
  }
  return lines.join('\n');
}

export function simplifyHtmlString(html: string): string {
  if (!html) return html;
  const KEEP_ATTRS = new Set(['id', 'class', 'href', 'src', 'alt', 'type', 'name', 'value', 'placeholder', 'action', 'method', 'for', 'role']);
  const REMOVE_TAGS = ['script', 'style', 'svg', 'noscript', 'link', 'meta', 'iframe', 'object', 'embed'];
  const MEANINGFUL = new Set(['img', 'input', 'br', 'hr', 'video', 'audio', 'canvas', 'textarea', 'select']);

  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const root = doc.body || doc.documentElement;

  for (const el of root.querySelectorAll(REMOVE_TAGS.join(','))) el.remove();
  for (const el of root.querySelectorAll('[style*="display:none"], [style*="display: none"], [hidden], [aria-hidden="true"]')) {
    el.remove();
  }

  const walker = doc.createTreeWalker(root, 128 /* NodeFilter.SHOW_COMMENT */);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode!.removeChild(c);

  for (const el of root.querySelectorAll('*')) {
    const attrs = [...el.attributes];
    for (const attr of attrs) {
      if (!KEEP_ATTRS.has(attr.name)) {
        el.removeAttribute(attr.name);
      }
    }
    if (el.classList && el.classList.length > 1) {
      let longest = '';
      for (const cls of el.classList) {
        if (cls.length > longest.length) longest = cls;
      }
      el.setAttribute('class', longest);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const el of root.querySelectorAll('*')) {
      if (MEANINGFUL.has(el.tagName.toLowerCase())) continue;
      if (!el.textContent!.trim() && !el.querySelector([...MEANINGFUL].join(','))) {
        el.remove();
        changed = true;
      }
    }
  }

  return root.innerHTML;
}

function resolveAndCleanHtmlUrls(html: string, baseUrl: string): string {
  if (!html || !baseUrl) return html;
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const root = doc.body || doc.documentElement;
  for (const el of root.querySelectorAll('[href]')) {
    try {
      const abs = new URL(el.getAttribute('href')!, baseUrl).href;
      el.setAttribute('href', cleanUrl(abs));
    } catch {}
  }
  for (const el of root.querySelectorAll('[src]')) {
    try {
      const abs = new URL(el.getAttribute('src')!, baseUrl).href;
      el.setAttribute('src', cleanUrl(abs));
    } catch {}
  }
  return root.innerHTML;
}

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_cid',
  '_ga', '_gl', '_gid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid',
  'fbclid', 'fb_action_ids', 'fb_action_types', 'fb_source', 'fb_ref',
  'msclkid',
  'twclid', 'ttclid', 'yclid', 'li_fat_id',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'vero_id', 'mkt_tok',
  's_cid', 's_kwcid', 'sa_t', 'ref', 'ref_src', 'ref_url',
  'trk', 'trkCampaign',
  'xkcb', 'camk', 'fvj', 'vjs', 'bb',
]);

export function cleanUrl(urlString: string): string {
  try {
    const url = new URL(urlString);
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key) || key.startsWith('trk.')) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (!changed) return urlString;
    let result = url.toString();
    if (result.endsWith('?')) result = result.slice(0, -1);
    return result;
  } catch {
    return urlString;
  }
}

export function extractLinksFromHtml(html: string, baseUrl: string): Array<{ title: string; url: string }> {
  const seen = new Set<string>();
  const links: Array<{ title: string; url: string }> = [];
  const re = /<a\s[^>]*href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawHref = m[1].trim();
    const title = m[2].replace(/<[^>]*>/g, '').trim();
    if (!rawHref || rawHref === '#' || rawHref.startsWith('javascript:') || rawHref.startsWith('data:')) continue;
    try {
      const abs = cleanUrl(new URL(rawHref, baseUrl).href);
      if (!seen.has(abs)) {
        seen.add(abs);
        links.push({ title, url: abs });
      }
    } catch {}
  }
  return links;
}

// --- Enriched Accessibility Snapshot ---

const KEEP_ROLES = new Set([
  'link', 'heading', 'button', 'textbox', 'searchbox',
  'row', 'cell', 'columnheader', 'rowheader',
  'StaticText', 'image', 'img',
  'combobox', 'checkbox', 'radio',
  'tab', 'tablist',
  'list', 'listitem',
  'option', 'switch', 'slider', 'spinbutton',
  'menu', 'menuitem',
  'navigation', 'main', 'form', 'search',
  'dialog', 'alertdialog', 'alert',
  'tree', 'treeitem', 'grid',
]);

const INTERACTIVE_ROLES = new Set([
  'link', 'button', 'textbox', 'searchbox',
  'combobox', 'checkbox', 'radio',
  'tab', 'option', 'switch', 'slider', 'spinbutton',
  'menuitem', 'treeitem',
]);

const SKIP_ROLES = new Set([
  'none', 'generic', 'InlineTextBox',
  'LayoutTable', 'LayoutTableCell', 'LayoutTableRow',
]);

export async function getEnrichedSnapshot(page: PageLike, { rootSelector }: { rootSelector?: string } = {}): Promise<EnrichedSnapshotResult> {
  const cdpSession = await (page as any).context().newCDPSession(page);
  try {
    const { nodes } = await cdpSession.send('Accessibility.getFullAXTree');

    if (!nodes || nodes.length === 0) {
      return { snapshot: '(empty page — no accessible elements)', refMap: new Map() };
    }

    let scopedRootBackendNodeId: number | null = null;
    if (rootSelector) {
      try {
        const { root } = await cdpSession.send('DOM.getDocument');
        const selectors = rootSelector.split(',').map((s: string) => s.trim());
        for (const sel of selectors) {
          try {
            const { nodeId: domNodeId } = await cdpSession.send('DOM.querySelector', {
              nodeId: root.nodeId, selector: sel,
            });
            if (domNodeId) {
              const { node: domNode } = await cdpSession.send('DOM.describeNode', { nodeId: domNodeId });
              scopedRootBackendNodeId = domNode.backendNodeId;
              break;
            }
          } catch {}
        }
      } catch {}
    }

    let pageOrigin = '';
    try {
      const currentUrl = page.url();
      if (currentUrl && currentUrl !== 'about:blank') {
        pageOrigin = new URL(currentUrl).origin;
      }
    } catch {}

    const nodeMap = new Map<string, any>();
    const childrenMap = new Map<string, string[]>();
    const parentMap = new Map<string, string>();

    for (const node of nodes) {
      nodeMap.set(node.nodeId, node);
      if (node.childIds) {
        childrenMap.set(node.nodeId, node.childIds);
        for (const childId of node.childIds) {
          parentMap.set(childId, node.nodeId);
        }
      }
    }

    const refMap = new Map<string, any>();
    let refCounter = 0;

    function getNodeUrl(node: any): string | null {
      if (!node.properties) return null;
      for (const prop of node.properties) {
        if (prop.name === 'url' && prop.value?.value) {
          return prop.value.value;
        }
      }
      return null;
    }

    function cleanNodeUrl(url: string | null): string | null {
      if (!url) return url;
      return cleanUrl(url);
    }

    function getStateFlags(node: any): string[] {
      const flags: string[] = [];
      if (!node.properties) return flags;
      for (const prop of node.properties) {
        if (prop.name === 'checked' && prop.value?.value === 'true') flags.push('checked');
        if (prop.name === 'disabled' && prop.value?.value === true) flags.push('disabled');
        if (prop.name === 'expanded') flags.push(prop.value?.value ? 'expanded' : 'collapsed');
        if (prop.name === 'pressed' && prop.value?.value === 'true') flags.push('pressed');
        if (prop.name === 'required' && prop.value?.value === true) flags.push('required');
      }
      return flags;
    }

    const lines: string[] = [];

    function renderNode(nodeId: string, depth: number): void {
      const node = nodeMap.get(nodeId);
      if (!node) return;

      const role = node.role?.value;
      if (!role) return;

      if (SKIP_ROLES.has(role)) {
        const children = childrenMap.get(nodeId) || [];
        for (const childId of children) {
          renderNode(childId, depth);
        }
        return;
      }

      const name = node.name?.value;
      const value = node.value?.value;

      const isKeep = KEEP_ROLES.has(role);
      const isSubstantialText = role === 'StaticText' && name && name.length > 2;

      if (!isKeep && !isSubstantialText) {
        const children = childrenMap.get(nodeId) || [];
        for (const childId of children) {
          renderNode(childId, depth);
        }
        return;
      }

      const indent = '  '.repeat(depth);
      const isInteractive = INTERACTIVE_ROLES.has(role);

      let ref = '';
      if (isInteractive) {
        ref = `e${++refCounter}`;
        refMap.set(ref, {
          role, name, value,
          nodeId: node.nodeId,
          backendDOMNodeId: node.backendDOMNodeId,
        });
      }

      const displayRole = role === 'StaticText' ? 'text' : role;
      const parts: string[] = [];

      if (ref) {
        parts.push(`[${displayRole} ${ref}]`);
      } else {
        parts.push(`[${displayRole}]`);
      }

      if (name) parts.push(`"${name}"`);
      if (value && value !== name) parts.push(`value="${value}"`);

      const url = getNodeUrl(node);
      if (url) {
        parts.push(`→ ${cleanNodeUrl(url)}`);
      }

      const flags = getStateFlags(node);
      if (flags.length > 0) {
        parts.push(`(${flags.join(', ')})`);
      }

      lines.push(`${indent}${parts.join(' ')}`);

      const children = childrenMap.get(nodeId) || [];
      for (const childId of children) {
        renderNode(childId, depth + 1);
      }
    }

    const rootIds: string[] = [];

    if (scopedRootBackendNodeId) {
      for (const node of nodes) {
        if (node.backendDOMNodeId === scopedRootBackendNodeId) {
          rootIds.push(node.nodeId);
          break;
        }
      }
    }

    if (rootIds.length === 0) {
      for (const node of nodes) {
        if (!parentMap.has(node.nodeId)) {
          rootIds.push(node.nodeId);
        }
      }
    }

    for (const rootId of rootIds) {
      renderNode(rootId, 0);
    }

    if (lines.length === 0) {
      return { snapshot: '(no interesting accessible elements found)', refMap: new Map() };
    }

    return { snapshot: lines.join('\n'), refMap };
  } finally {
    await cdpSession.detach().catch(() => {});
  }
}

export async function getContent(page: PageLike, { scope = 'article', format = 'markdown', element }: ContentOptions = {}): Promise<string | object> {
  // Accessibility tree — handled separately
  if (format === 'atree') {
    let rootSelector: string | undefined;
    if (scope !== 'article' && scope !== 'full') {
      rootSelector = scope;
    } else if (scope === 'article') {
      rootSelector = 'main, article, [role="main"]';
    }
    const { snapshot } = await getEnrichedSnapshot(page, { rootSelector });
    const pageUrl = page.url();
    const title = await page.title();
    return `# ${title}\n# ${pageUrl}\n\n${snapshot}`;
  }

  // If scope is not 'article' or 'full', treat it as a CSS element selector
  if (scope !== 'article' && scope !== 'full') {
    element = scope;
    scope = 'article';
  }

  if (scope === 'article') {
    if (element) {
      const extracted = await (page as any).evaluate((selector: string) => {
        const els = document.querySelectorAll(selector);
        if (els.length === 0) return null;
        const parts: string[] = [];
        for (const el of els) {
          const clone = el.cloneNode(true) as Element;
          for (const rm of clone.querySelectorAll('script, style, svg, link[rel="stylesheet"], noscript')) {
            rm.remove();
          }
          parts.push(clone.innerHTML);
        }
        return parts.join('\n');
      }, element);

      if (!extracted) {
        throw new Error(`Element not found: ${element}`);
      }

      const pageUrl = page.url();
      const title = await page.title();
      const cleanedHtml = resolveAndCleanHtmlUrls(extracted, pageUrl);

      switch (format) {
        case 'shtml':
          return prettifyHtml(simplifyHtmlString(cleanedHtml));
        case 'html':
          return prettifyHtml(cleanedHtml);
        case 'json':
          return { url: pageUrl, title, html: cleanedHtml, markdown: resolveMarkdownUrls(htmlToMarkdown(cleanedHtml), pageUrl) };
        case 'links':
          return { url: pageUrl, title, links: extractLinksFromHtml(cleanedHtml, pageUrl) };
        case 'markdown':
        default: {
          const header = title ? `# ${title}\n\nURL: ${pageUrl}\n\n---\n\n` : '';
          return header + resolveMarkdownUrls(htmlToMarkdown(extracted), pageUrl);
        }
      }
    }

    const html = await (page as any).evaluate(() => {
      const tagged: Element[] = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('[data-cf-hidden]')) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          el.setAttribute('data-cf-hidden', '1');
          tagged.push(el);
        }
      }
      const clone = document.cloneNode(true) as Document;
      for (const el of tagged) el.removeAttribute('data-cf-hidden');
      for (const el of clone.querySelectorAll('[data-cf-hidden], script, style, svg, link[rel="stylesheet"], noscript, img[src^="data:"]')) {
        el.remove();
      }
      return clone.documentElement.outerHTML;
    });
    const pageUrl = page.url();

    switch (format) {
      case 'shtml': {
        const result = await Defuddle(html, pageUrl);
        const cleaned = resolveAndCleanHtmlUrls(result.content || '', pageUrl);
        return prettifyHtml(simplifyHtmlString(cleaned));
      }
      case 'html': {
        const result = await Defuddle(html, pageUrl);
        return prettifyHtml(resolveAndCleanHtmlUrls(result.content || '', pageUrl));
      }
      case 'json': {
        const result: any = await Defuddle(html, pageUrl, { separateMarkdown: true });
        if (result.markdown) result.markdown = resolveMarkdownUrls(result.markdown, pageUrl);
        if (result.content) result.content = resolveAndCleanHtmlUrls(result.content, pageUrl);
        return result;
      }
      case 'links': {
        const result = await Defuddle(html, pageUrl);
        const title = await page.title();
        const links = extractLinksFromHtml(result.content || '', pageUrl);
        return { url: pageUrl, title, links };
      }
      case 'markdown':
      default: {
        const result = await Defuddle(html, pageUrl, { markdown: true });
        const meta: string[] = [];
        if (result.title) meta.push(`# ${result.title}`);
        if (result.author || result.published) {
          const parts: string[] = [];
          if (result.author) parts.push(result.author);
          if (result.published) parts.push(result.published.replace(/T.*$/, ''));
          meta.push(parts.join(' · '));
        }
        if (result.site) meta.push(`Source: ${result.site}`);
        meta.push(`URL: ${pageUrl}`);
        const header = meta.length ? meta.join('\n') + '\n\n---\n\n' : '';
        return header + resolveMarkdownUrls(htmlTablesToText(result.content || ''), pageUrl);
      }
    }
  } else {
    // Full page extraction
    switch (format) {
      case 'shtml': {
        const fullHtml = await page.content();
        const pageUrl = page.url();
        return prettifyHtml(simplifyHtmlString(resolveAndCleanHtmlUrls(fullHtml, pageUrl)));
      }
      case 'html': {
        const fullHtml = await page.content();
        const pageUrl = page.url();
        return prettifyHtml(resolveAndCleanHtmlUrls(fullHtml, pageUrl));
      }
      case 'json': {
        const html = await page.content();
        const pageUrl = page.url();
        const title = await page.title();
        const cleanedHtml = resolveAndCleanHtmlUrls(html, pageUrl);
        const markdown = resolveMarkdownUrls(htmlToMarkdown(cleanedHtml), pageUrl);
        return { url: pageUrl, title, html: cleanedHtml, markdown };
      }
      case 'links': {
        const pageUrl = page.url();
        const title = await page.title();
        const rawLinks: Array<{ title: string; url: string }> = await (page as any).evaluate(() => {
          const seen = new Set<string>();
          const result: Array<{ title: string; url: string }> = [];
          for (const a of document.querySelectorAll('a[href]')) {
            const url = (a as HTMLAnchorElement).href;
            if (!url || url === '#' || url.startsWith('javascript:') || url.startsWith('data:')) continue;
            if (seen.has(url)) continue;
            seen.add(url);
            result.push({ title: (a.textContent || '').trim(), url });
          }
          return result;
        });
        const seen = new Set<string>();
        const links: Array<{ title: string; url: string }> = [];
        for (const link of rawLinks) {
          const cleaned = cleanUrl(link.url);
          if (!seen.has(cleaned)) {
            seen.add(cleaned);
            links.push({ title: link.title, url: cleaned });
          }
        }
        return { url: pageUrl, title, links };
      }
      case 'markdown':
      default: {
        const html = await page.content();
        const pageUrl = page.url();
        const markdown = resolveMarkdownUrls(htmlToMarkdown(html), pageUrl);
        const title = await page.title();
        const header = title ? `# ${title}\n\nURL: ${pageUrl}\n\n---\n\n` : '';
        return header + markdown;
      }
    }
  }
}
