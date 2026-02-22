/**
 * Content Extractor
 * Shared module for extracting page content as markdown, HTML, or JSON.
 * Used by both the /get/content endpoint and the script runner.
 */

import { NodeHtmlMarkdown } from 'node-html-markdown';
import { Defuddle } from 'defuddle/node';
import { JSDOM } from 'jsdom';

/**
 * Custom translators that flatten tables into plain text (rows as lines, cells as spaces).
 * This preserves links and formatting inside cells while removing all table structure.
 */
const TABLE_TRANSLATORS = {
  'table': { prefix: '\n', postfix: '\n' },
  'thead': {},
  'tbody': {},
  'tfoot': {},
  'tr': { postfix: '\n', surroundingNewlines: false },
  'td': { postfix: ' ', surroundingNewlines: false },
  'th': { postfix: ' ', surroundingNewlines: false },
};

/**
 * Convert full HTML to markdown with tables flattened to plain text.
 */
function htmlToMarkdown(html) {
  return NodeHtmlMarkdown.translate(html, { maxConsecutiveNewlines: 2 }, TABLE_TRANSLATORS);
}

/**
 * Resolve all relative and protocol-relative URLs in markdown to absolute URLs.
 * Handles [text](url) and ![alt](url) patterns.
 */
function resolveMarkdownUrls(markdown, baseUrl) {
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

/**
 * Convert HTML <table> blocks embedded in markdown text to plain text.
 * Finds each outermost <table>...</table> and converts it using NodeHtmlMarkdown
 * with custom table translators, preserving the surrounding markdown as-is.
 */
function htmlTablesToText(text) {
  if (!/<table[\s>]/i.test(text)) return text;

  let result = '';
  let pos = 0;
  const lower = text.toLowerCase();

  while (pos < text.length) {
    const start = lower.indexOf('<table', pos);
    if (start === -1) { result += text.slice(pos); break; }

    result += text.slice(pos, start);

    // Find matching </table> with nesting support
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

/**
 * Prettify HTML with indentation.
 */
const BLOCK_TAGS = new Set([
  'html', 'head', 'body', 'div', 'section', 'article', 'main', 'aside', 'nav',
  'header', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'form', 'fieldset', 'details', 'summary', 'figure', 'figcaption',
  'dl', 'dt', 'dd', 'pre', 'hr', 'br',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'col']);

function prettifyHtml(html) {
  if (!html) return html;
  const tokens = html.match(/<[^>]+>|[^<]+/g);
  if (!tokens) return html;
  const lines = [];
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
      if (isBlock) lines.push('  '.repeat(depth) + token.trim());
      else lines.push('  '.repeat(depth) + token.trim());
      if (isBlock && !isVoid && !token.endsWith('/>')) depth++;
    } else {
      const text = token.trim();
      if (text) lines.push('  '.repeat(depth) + text);
    }
  }
  return lines.join('\n');
}


/**
 * Simplify an HTML string server-side using jsdom: strip non-essential attributes,
 * keep only the longest class name, remove clutter and empty elements.
 */
function simplifyHtmlString(html) {
  if (!html) return html;
  const KEEP_ATTRS = new Set(['id', 'class', 'href', 'src', 'alt', 'type', 'name', 'value', 'placeholder', 'action', 'method', 'for', 'role']);
  const REMOVE_TAGS = ['script', 'style', 'svg', 'noscript', 'link', 'meta', 'iframe', 'object', 'embed'];
  const MEANINGFUL = new Set(['img', 'input', 'br', 'hr', 'video', 'audio', 'canvas', 'textarea', 'select']);

  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const root = doc.body || doc.documentElement;

  // Remove clutter tags
  for (const el of root.querySelectorAll(REMOVE_TAGS.join(','))) el.remove();

  // Remove hidden elements
  for (const el of root.querySelectorAll('[style*="display:none"], [style*="display: none"], [hidden], [aria-hidden="true"]')) {
    el.remove();
  }

  // Remove comment nodes
  const walker = doc.createTreeWalker(root, 128 /* NodeFilter.SHOW_COMMENT */);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode.removeChild(c);

  // Process all elements: strip attributes, simplify classes
  for (const el of root.querySelectorAll('*')) {
    const attrs = [...el.attributes];
    for (const attr of attrs) {
      if (!KEEP_ATTRS.has(attr.name)) {
        el.removeAttribute(attr.name);
      }
    }
    // Simplify class: keep only the longest class name
    if (el.classList && el.classList.length > 1) {
      let longest = '';
      for (const cls of el.classList) {
        if (cls.length > longest.length) longest = cls;
      }
      el.setAttribute('class', longest);
    }
  }

  // Remove empty elements (no text, no meaningful children) — multiple passes
  let changed = true;
  while (changed) {
    changed = false;
    for (const el of root.querySelectorAll('*')) {
      if (MEANINGFUL.has(el.tagName.toLowerCase())) continue;
      if (!el.textContent.trim() && !el.querySelector([...MEANINGFUL].join(','))) {
        el.remove();
        changed = true;
      }
    }
  }

  return root.innerHTML;
}

/**
 * Resolve relative URLs to absolute and clean tracking params in HTML strings.
 * Processes href and src attributes using jsdom.
 */
function resolveAndCleanHtmlUrls(html, baseUrl) {
  if (!html || !baseUrl) return html;
  const dom = new JSDOM(html);
  const doc = dom.window.document;
  const root = doc.body || doc.documentElement;
  for (const el of root.querySelectorAll('[href]')) {
    try {
      const abs = new URL(el.getAttribute('href'), baseUrl).href;
      el.setAttribute('href', cleanUrl(abs));
    } catch {}
  }
  for (const el of root.querySelectorAll('[src]')) {
    try {
      const abs = new URL(el.getAttribute('src'), baseUrl).href;
      el.setAttribute('src', cleanUrl(abs));
    } catch {}
  }
  return root.innerHTML;
}

/**
 * Extract content from a Playwright page.
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {{ scope?: 'article'|'full', format?: 'markdown'|'html'|'json'|'shtml' }} options
 * @returns {Promise<string|object>} - markdown/html string, or JSON object
 */

/**
 * Known tracking/analytics query parameters that are safe to strip from URLs.
 */
const TRACKING_PARAMS = new Set([
  // Google Analytics / Ads
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_cid',
  '_ga', '_gl', '_gid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid',
  // Facebook / Meta
  'fbclid', 'fb_action_ids', 'fb_action_types', 'fb_source', 'fb_ref',
  // Microsoft / Bing
  'msclkid',
  // Social / other ad platforms
  'twclid', 'ttclid', 'yclid', 'li_fat_id',
  // Email marketing
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'vero_id', 'mkt_tok',
  // Misc analytics / tracking
  's_cid', 's_kwcid', 'sa_t', 'ref', 'ref_src', 'ref_url',
  'trk', 'trkCampaign',
  // Indeed-specific
  'xkcb', 'camk', 'fvj', 'vjs', 'bb',
]);

/**
 * Strip known tracking query parameters from a URL string.
 * Returns the cleaned URL, or the original string if parsing fails.
 */
function cleanUrl(urlString) {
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
    // Remove trailing '?' when all params were stripped
    let result = url.toString();
    if (result.endsWith('?')) result = result.slice(0, -1);
    return result;
  } catch {
    return urlString;
  }
}

/**
 * Extract links from an HTML string using regex.
 * Returns deduplicated array of { title, url } with absolute URLs.
 */
function extractLinksFromHtml(html, baseUrl) {
  const seen = new Set();
  const links = [];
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

// Roles to keep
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

// Roles that are interactive and get ref IDs
const INTERACTIVE_ROLES = new Set([
  'link', 'button', 'textbox', 'searchbox',
  'combobox', 'checkbox', 'radio',
  'tab', 'option', 'switch', 'slider', 'spinbutton',
  'menuitem', 'treeitem',
]);

// Roles to skip entirely
const SKIP_ROLES = new Set([
  'none', 'generic', 'InlineTextBox',
  'LayoutTable', 'LayoutTableCell', 'LayoutTableRow',
]);

/**
 * Get enriched accessibility snapshot with tree structure and URLs.
 * @param {import('playwright-core').Page} page
 * @param {{ rootSelector?: string }} options - Optional CSS selector to scope the tree
 * Returns { snapshot: string, refMap: Map }
 */
export async function getEnrichedSnapshot(page, { rootSelector } = {}) {
  const cdpSession = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdpSession.send('Accessibility.getFullAXTree');

    if (!nodes || nodes.length === 0) {
      return { snapshot: '(empty page — no accessible elements)', refMap: new Map() };
    }

    // Resolve the root AX node when a CSS selector is provided
    let scopedRootBackendNodeId = null;
    if (rootSelector) {
      try {
        const { root } = await cdpSession.send('DOM.getDocument');
        // Try each selector in a comma-separated list
        const selectors = rootSelector.split(',').map(s => s.trim());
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

    // Get current page origin for relative URLs
    let pageOrigin = '';
    try {
      const currentUrl = page.url();
      if (currentUrl && currentUrl !== 'about:blank') {
        pageOrigin = new URL(currentUrl).origin;
      }
    } catch {}

    // Build node map and parent-child relationships
    const nodeMap = new Map();
    const childrenMap = new Map(); // nodeId -> children nodeIds
    const parentMap = new Map();   // nodeId -> parent nodeId

    for (const node of nodes) {
      nodeMap.set(node.nodeId, node);
      if (node.childIds) {
        childrenMap.set(node.nodeId, node.childIds);
        for (const childId of node.childIds) {
          parentMap.set(childId, node.nodeId);
        }
      }
    }

    const refMap = new Map();
    let refCounter = 0;

    // Extract URL from node properties
    function getNodeUrl(node) {
      if (!node.properties) return null;
      for (const prop of node.properties) {
        if (prop.name === 'url' && prop.value?.value) {
          return prop.value.value;
        }
      }
      return null;
    }

    // Clean tracking params from URL
    function cleanNodeUrl(url) {
      if (!url) return url;
      return cleanUrl(url);
    }

    // Get node state flags
    function getStateFlags(node) {
      const flags = [];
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

    // Recursively build the tree
    const lines = [];

    function renderNode(nodeId, depth) {
      const node = nodeMap.get(nodeId);
      if (!node) return;

      const role = node.role?.value;
      if (!role) return;

      // Skip filtered roles
      if (SKIP_ROLES.has(role)) {
        // Still process children of skipped nodes
        const children = childrenMap.get(nodeId) || [];
        for (const childId of children) {
          renderNode(childId, depth);
        }
        return;
      }

      const name = node.name?.value;
      const value = node.value?.value;

      // Check if this role is interesting
      const isKeep = KEEP_ROLES.has(role);
      const isSubstantialText = role === 'StaticText' && name && name.length > 2;

      if (!isKeep && !isSubstantialText) {
        // Process children at same depth
        const children = childrenMap.get(nodeId) || [];
        for (const childId of children) {
          renderNode(childId, depth);
        }
        return;
      }

      const indent = '  '.repeat(depth);
      const isInteractive = INTERACTIVE_ROLES.has(role);

      // Assign ref ID only to interactive elements
      let ref = '';
      if (isInteractive) {
        ref = `e${++refCounter}`;
        refMap.set(ref, {
          role,
          name,
          value,
          nodeId: node.nodeId,
          backendDOMNodeId: node.backendDOMNodeId,
        });
      }

      // Build the line
      const displayRole = role === 'StaticText' ? 'text' : role;
      const parts = [];

      if (ref) {
        parts.push(`[${displayRole} ${ref}]`);
      } else {
        parts.push(`[${displayRole}]`);
      }

      if (name) parts.push(`"${name}"`);
      if (value && value !== name) parts.push(`value="${value}"`);

      // URL for links
      const url = getNodeUrl(node);
      if (url) {
        parts.push(`→ ${cleanNodeUrl(url)}`);
      }

      // State flags
      const flags = getStateFlags(node);
      if (flags.length > 0) {
        parts.push(`(${flags.join(', ')})`);
      }

      lines.push(`${indent}${parts.join(' ')}`);

      // Process children
      const children = childrenMap.get(nodeId) || [];
      for (const childId of children) {
        renderNode(childId, depth + 1);
      }
    }

    // Find root node(s) for rendering
    const rootIds = [];

    if (scopedRootBackendNodeId) {
      // Find the AX node matching the scoped DOM element
      for (const node of nodes) {
        if (node.backendDOMNodeId === scopedRootBackendNodeId) {
          rootIds.push(node.nodeId);
          break;
        }
      }
    }

    // Fall back to tree roots (nodes without parents) if no scoped root found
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

export async function getContent(page, { scope = 'article', format = 'markdown', element } = {}) {
  // Accessibility tree — handled separately with its own scope logic
  if (format === 'atree') {
    let rootSelector;
    if (scope !== 'article' && scope !== 'full') {
      rootSelector = scope; // CSS selector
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
    // If an element selector is provided, extract that element's content directly
    // instead of running Defuddle article detection.
    if (element) {
      const extracted = await page.evaluate((selector) => {
        const els = document.querySelectorAll(selector);
        if (els.length === 0) return null;
        const parts = [];
        for (const el of els) {
          const clone = el.cloneNode(true);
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
        case 'shtml': {
          return prettifyHtml(simplifyHtmlString(cleanedHtml));
        }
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

    // Strip scripts, styles, SVGs, and other non-content elements in-browser
    // before serializing — dramatically reduces HTML size for Defuddle parsing.
    const html = await page.evaluate(() => {
      // Tag elements hidden by CSS (e.g. cookie banners hidden by extensions)
      // before cloning, since the clone loses computed styles
      const tagged = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('[data-cf-hidden]')) continue;
        const style = getComputedStyle(el);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.opacity === '0'
        ) {
          el.setAttribute('data-cf-hidden', '1');
          tagged.push(el);
        }
      }

      const clone = document.cloneNode(true);

      // Clean up tags from live DOM immediately
      for (const el of tagged) el.removeAttribute('data-cf-hidden');

      // Remove hidden-tagged + non-content elements from clone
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
        const result = await Defuddle(html, pageUrl, { separateMarkdown: true });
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
        const meta = [];
        if (result.title) meta.push(`# ${result.title}`);
        if (result.author || result.published) {
          const parts = [];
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
    // Full page extraction — use custom table translators directly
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
        const rawLinks = await page.evaluate(() => {
          const seen = new Set();
          const result = [];
          for (const a of document.querySelectorAll('a[href]')) {
            const url = a.href;
            if (!url || url === '#' || url.startsWith('javascript:') || url.startsWith('data:')) continue;
            if (seen.has(url)) continue;
            seen.add(url);
            result.push({ title: (a.textContent || '').trim(), url });
          }
          return result;
        });
        // Clean tracking params and re-deduplicate
        const seen = new Set();
        const links = [];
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
