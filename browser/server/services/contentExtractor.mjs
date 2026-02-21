/**
 * Content Extractor
 * Shared module for extracting page content as markdown, HTML, or JSON.
 * Used by both the /get/content endpoint and the script runner.
 */

import { NodeHtmlMarkdown } from 'node-html-markdown';
import { Defuddle } from 'defuddle/node';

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
 * Extract content from a Playwright page.
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {{ scope?: 'article'|'full', format?: 'markdown'|'html'|'json' }} options
 * @returns {Promise<string|object>} - markdown/html string, or JSON object
 */
export async function getContent(page, { scope = 'article', format = 'markdown' } = {}) {
  if (scope === 'article') {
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
      case 'html': {
        const result = await Defuddle(html, pageUrl);
        return result.content || '';
      }
      case 'json': {
        const result = await Defuddle(html, pageUrl, { separateMarkdown: true });
        return result;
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
        return header + htmlTablesToText(result.content || '');
      }
    }
  } else {
    // Full page extraction — use custom table translators directly
    switch (format) {
      case 'html': {
        return await page.content();
      }
      case 'json': {
        const html = await page.content();
        const pageUrl = page.url();
        const title = await page.title();
        const markdown = htmlToMarkdown(html);
        return { url: pageUrl, title, html, markdown };
      }
      case 'markdown':
      default: {
        const html = await page.content();
        const markdown = htmlToMarkdown(html);
        const pageUrl = page.url();
        const title = await page.title();
        const header = title ? `# ${title}\n\nURL: ${pageUrl}\n\n---\n\n` : '';
        return header + markdown;
      }
    }
  }
}
