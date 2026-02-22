import { describe, it, expect } from 'vitest';
import { cleanUrl, resolveMarkdownUrls, extractLinksFromHtml, htmlToMarkdown, simplifyHtmlString } from '../services/contentExtractor.js';

describe('cleanUrl', () => {
  it('strips UTM parameters', () => {
    expect(cleanUrl('https://example.com/page?utm_source=google&utm_medium=cpc&title=hello'))
      .toBe('https://example.com/page?title=hello');
  });

  it('strips fbclid', () => {
    expect(cleanUrl('https://example.com/?fbclid=abc123'))
      .toBe('https://example.com/');
  });

  it('strips gclid', () => {
    expect(cleanUrl('https://example.com/?gclid=xyz&id=5'))
      .toBe('https://example.com/?id=5');
  });

  it('preserves non-tracking params', () => {
    expect(cleanUrl('https://example.com/search?q=hello&page=2'))
      .toBe('https://example.com/search?q=hello&page=2');
  });

  it('handles URLs without params', () => {
    expect(cleanUrl('https://example.com/page')).toBe('https://example.com/page');
  });

  it('returns original on invalid URL', () => {
    expect(cleanUrl('not-a-url')).toBe('not-a-url');
  });
});

describe('resolveMarkdownUrls', () => {
  it('resolves relative URLs', () => {
    const md = '[link](/about)';
    const result = resolveMarkdownUrls(md, 'https://example.com/page');
    expect(result).toContain('https://example.com/about');
  });

  it('resolves protocol-relative URLs', () => {
    const md = '[link](//cdn.example.com/file.js)';
    const result = resolveMarkdownUrls(md, 'https://example.com');
    expect(result).toContain('https://cdn.example.com/file.js');
  });

  it('preserves absolute URLs', () => {
    const md = '[link](https://other.com/page)';
    const result = resolveMarkdownUrls(md, 'https://example.com');
    expect(result).toContain('https://other.com/page');
  });
});

describe('extractLinksFromHtml', () => {
  it('extracts links from anchor tags', () => {
    const html = '<a href="/page1">Page 1</a><a href="/page2">Page 2</a>';
    const links = extractLinksFromHtml(html, 'https://example.com');
    expect(links).toHaveLength(2);
    expect(links[0].url).toBe('https://example.com/page1');
    expect(links[0].title).toBe('Page 1');
  });

  it('deduplicates links', () => {
    const html = '<a href="/page">Link A</a><a href="/page">Link B</a>';
    const links = extractLinksFromHtml(html, 'https://example.com');
    expect(links).toHaveLength(1);
  });

  it('resolves relative URLs', () => {
    const html = '<a href="sub/page">Link</a>';
    const links = extractLinksFromHtml(html, 'https://example.com/dir/');
    expect(links[0].url).toContain('https://example.com/');
  });
});

describe('htmlToMarkdown', () => {
  it('converts basic HTML to markdown', () => {
    const md = htmlToMarkdown('<h1>Title</h1><p>Hello <strong>world</strong></p>');
    expect(md).toContain('Title');
    expect(md).toContain('**world**');
  });

  it('handles empty input', () => {
    expect(htmlToMarkdown('')).toBe('');
  });
});

describe('simplifyHtmlString', () => {
  it('removes non-kept attributes', () => {
    const result = simplifyHtmlString('<div data-tracking="abc" onclick="evil()">Hello</div>');
    expect(result).not.toContain('data-tracking');
    expect(result).not.toContain('onclick');
    expect(result).toContain('Hello');
  });

  it('keeps essential attributes', () => {
    const result = simplifyHtmlString('<a href="/page" class="link">Click</a>');
    expect(result).toContain('href="/page"');
    expect(result).toContain('class=');
  });

  it('strips comment tags', () => {
    const result = simplifyHtmlString('<!-- comment --><p>text</p>');
    expect(result).not.toContain('<!--');
  });

  it('removes script and style tags', () => {
    const result = simplifyHtmlString('<p>text</p><script>alert(1)</script><style>.x{}</style>');
    expect(result).not.toContain('script');
    expect(result).not.toContain('style');
    expect(result).toContain('text');
  });
});
