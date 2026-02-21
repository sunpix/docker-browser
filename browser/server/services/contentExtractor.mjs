/**
 * Content Extractor
 * Shared module for extracting page content as markdown, HTML, or JSON.
 * Used by both the /get/content endpoint and the script runner.
 */

import { NodeHtmlMarkdown } from 'node-html-markdown';

/**
 * Extract content from a Playwright page.
 * @param {import('playwright-core').Page} page - Playwright page object
 * @param {{ scope?: 'article'|'full', format?: 'markdown'|'html'|'json' }} options
 * @returns {Promise<string|object>} - markdown/html string, or JSON object
 */
export async function getContent(page, { scope = 'article', format = 'markdown' } = {}) {
  if (scope === 'article') {
    const { Defuddle } = await import('defuddle/node');
    const html = await page.content();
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
        return header + (result.content || '');
      }
    }
  } else {
    // Full page extraction
    switch (format) {
      case 'html': {
        return await page.content();
      }
      case 'json': {
        const html = await page.content();
        const pageUrl = page.url();
        const title = await page.title();
        const markdown = NodeHtmlMarkdown.translate(html, { maxConsecutiveNewlines: 2 });
        return { url: pageUrl, title, html, markdown };
      }
      case 'markdown':
      default: {
        const html = await page.content();
        const markdown = NodeHtmlMarkdown.translate(html, { maxConsecutiveNewlines: 2 });
        const pageUrl = page.url();
        const title = await page.title();
        const header = title ? `# ${title}\n\nURL: ${pageUrl}\n\n---\n\n` : '';
        return header + markdown;
      }
    }
  }
}
