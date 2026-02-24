/**
 * Script Runner
 * Executes user-provided Playwright scripts against the local browser via CDP.
 * Scripts run in a sandboxed vm context with no access to Node.js internals.
 */

import vm from 'vm';
import { getContent as extractContent } from './contentExtractor.js';
import { getOrCreateContext } from './sessionManager.js';
import { wrapPage } from './pageWrapper.js';
import { createLLMTools } from './llmTools.js';
import type { ScriptResult } from './types.js';
import type { Page } from 'playwright-core';

export interface ScriptRunOptions {
  vpn?: string;
  scraper?: boolean;
}

interface BlockedPattern {
  pattern: RegExp;
  name: string;
}

export function validateCode(code: string): void {
  const blocked: BlockedPattern[] = [
    { pattern: /\bimport\s*\(/g, name: 'dynamic import' },
    { pattern: /\bprocess\b/g, name: 'process' },
    { pattern: /\brequire\s*\(/g, name: 'require()' },
    { pattern: /\bglobalThis\b/g, name: 'globalThis' },
    { pattern: /\bglobal\b/g, name: 'global' },
  ];
  for (const { pattern, name } of blocked) {
    if (pattern.test(code)) {
      throw new Error(`Blocked: "${name}" is not allowed in scripts`);
    }
  }
}

export async function runScript(code: string, timeoutMs = 30000, sessionId = 'default', tenantId: string, opts: ScriptRunOptions = {}): Promise<ScriptResult> {
  const output: string[] = [];
  const startTime = Date.now();
  let page: Page | null = null;
  const extraPages: Page[] = [];

  const log = (...args: unknown[]) => {
    output.push(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' '));
  };

  // LLM tools (only created in scraper mode)
  const llmTools = opts.scraper ? createLLMTools(tenantId) : null;

  try {
    const { context } = await getOrCreateContext(tenantId, sessionId, opts);
    const rawPage = await context.newPage();
    page = rawPage;

    const makeGetContent = (targetPage: Page) => async ({ format = 'markdown', scope = 'article' } = {}) => {
      const result = await extractContent(targetPage, { format, scope });
      const content = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      // In scraper mode, return plain string so strategies can pass it directly to llm.extract
      if (opts.scraper) return content;
      const url = targetPage.url();
      const title = await targetPage.title();
      return { content, format, scope, url, title };
    };

    const getContent = makeGetContent(rawPage);

    const wrappedPage = wrapPage(rawPage, {
      async getContent(_page: Page, ...args: unknown[]) {
        const options = (args[0] as { format?: string; scope?: string } | undefined) || {};
        return getContent(options);
      },
    });

    // Strip outer async IIFE wrapper if present (prevents double-wrapping)
    let cleanCode = code;
    if (opts.scraper) {
      const iife = cleanCode.match(/^\s*\(async\s*\(\)\s*=>\s*\{([\s\S]*)\}\s*\)\s*\(\s*\)\s*;?\s*$/);
      if (iife) {
        cleanCode = iife[1];
      }
    }

    validateCode(cleanCode);

    const sandbox: Record<string, unknown> = {
      page: wrappedPage,
      console: Object.freeze({ log, info: log, warn: log, error: log }),
      getContent,
      setTimeout: (fn: (...args: unknown[]) => void, ms: number) => setTimeout(fn, Math.min(ms, timeoutMs)),
      clearTimeout,
      URL, JSON, Object, Array, Map, Set, Date, Math, RegExp, Promise,
      parseInt, parseFloat, isNaN, isFinite, Number, String, Boolean,
      encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
      btoa, atob,
      // Dynamic location shim: delegates to page.url() so it always reflects the current page
      get location() {
        try {
          const url = rawPage.url();
          const u = new URL(url);
          return { href: u.href, origin: u.origin, hostname: u.hostname, pathname: u.pathname, protocol: u.protocol, search: u.search, hash: u.hash, host: u.host, port: u.port };
        } catch {
          return { href: 'about:blank', origin: '', hostname: '', pathname: '/', protocol: 'https:', search: '', hash: '', host: '', port: '' };
        }
      },
    };

    // Scraper mode: inject llm and openTab
    if (opts.scraper && llmTools) {
      sandbox.llm = Object.freeze({
        extract: llmTools.tools.extract,
      });

      sandbox.openTab = async (url?: string) => {
        const newRawPage = await context.newPage();
        extraPages.push(newRawPage);
        const newGetContent = makeGetContent(newRawPage);
        const newWrapped = wrapPage(newRawPage, {
          async getContent(_page: Page, ...args: unknown[]) {
            const options = (args[0] as { format?: string; scope?: string } | undefined) || {};
            return newGetContent(options);
          },
        });
        if (url) await newRawPage.goto(url);
        return newWrapped;
      };
    }

    const vmContext = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false },
    });
    const script = new vm.Script(`(async () => { ${cleanCode} })()`, {
      filename: opts.scraper ? 'scraper-strategy.js' : 'user-script.js',
    });

    await Promise.race([
      script.runInContext(vmContext, { timeout: timeoutMs }),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Script timed out after ${timeoutMs}ms`)), timeoutMs)),
    ]);

    const result: ScriptResult = { output, error: null, duration: Date.now() - startTime };

    // Attach LLM metrics in scraper mode
    if (llmTools) {
      result.llmCalls = llmTools.tracker.calls;
      result.cacheHits = llmTools.tracker.cacheHits;
      result.llmTokens = {
        input: llmTools.tracker.totalInputTokens,
        output: llmTools.tracker.totalOutputTokens,
      };
    }

    return result;
  } catch (err: any) {
    const result: ScriptResult = { output, error: err.message, duration: Date.now() - startTime };
    if (llmTools) {
      result.llmCalls = llmTools.tracker.calls;
      result.cacheHits = llmTools.tracker.cacheHits;
      result.llmTokens = {
        input: llmTools.tracker.totalInputTokens,
        output: llmTools.tracker.totalOutputTokens,
      };
    }
    return result;
  } finally {
    // Clean up all opened pages (extra tabs first, then main)
    for (const p of extraPages) {
      try { await p.close(); } catch { /* ignore */ }
    }
    if (page) {
      try { await page.close(); } catch { /* ignore */ }
    }
  }
}

export const DEMO_SCRIPTS = [
  {
    name: 'Browser Info (offline)',
    description: 'Check browser fingerprint and stealth — works without network',
    code: `const info = await page.evaluate(() => ({
  userAgent: navigator.userAgent,
  platform: navigator.platform,
  webdriver: navigator.webdriver,
  languages: navigator.languages,
  hardwareConcurrency: navigator.hardwareConcurrency,
  deviceMemory: navigator.deviceMemory,
  cookieEnabled: navigator.cookieEnabled,
  doNotTrack: navigator.doNotTrack,
  vendor: navigator.vendor,
  maxTouchPoints: navigator.maxTouchPoints,
  screen: { width: screen.width, height: screen.height, colorDepth: screen.colorDepth },
}));
console.log('=== Browser Fingerprint ===');
console.log('User Agent:', info.userAgent);
console.log('Platform:', info.platform);
console.log('Webdriver:', info.webdriver, info.webdriver === false ? '(stealth OK)' : '(DETECTED!)');
console.log('Languages:', JSON.stringify(info.languages));
console.log('CPU cores:', info.hardwareConcurrency);
console.log('Device memory:', info.deviceMemory, 'GB');
console.log('Cookies:', info.cookieEnabled);
console.log('Do Not Track:', info.doNotTrack);
console.log('Vendor:', info.vendor);
console.log('Touch points:', info.maxTouchPoints);
console.log('Screen:', info.screen.width + 'x' + info.screen.height, '(' + info.screen.colorDepth + 'bit)');`,
  },
  {
    name: 'Hello World',
    description: 'Navigate to example.com and log the title',
    code: `await page.goto('https://example.com');
const title = await page.title();
console.log('Page title:', title);
console.log('URL:', page.url());`,
  },
  {
    name: 'Bot Detection Test',
    description: 'Check if the browser passes bot detection',
    code: `await page.goto('https://bot.sannysoft.com');
await page.waitForTimeout(3000);
const results = await page.evaluate(() => {
  const rows = document.querySelectorAll('table tr');
  const data = {};
  rows.forEach(row => {
    const cells = row.querySelectorAll('td');
    if (cells.length >= 2) {
      data[cells[0].textContent.trim()] = cells[1].textContent.trim();
    }
  });
  return data;
});
console.log('Bot detection results:');
Object.entries(results).forEach(([key, val]) => {
  console.log('  ' + key + ': ' + val);
});`,
  },
  {
    name: 'Check IP Address',
    description: 'Verify VPN is working by checking public IP',
    code: `await page.goto('https://api.ipify.org?format=json');
const text = await page.textContent('body');
const data = JSON.parse(text);
console.log('Public IP:', data.ip);

await page.goto('https://ipinfo.io/json');
const info = JSON.parse(await page.textContent('body'));
console.log('City:', info.city);
console.log('Region:', info.region);
console.log('Country:', info.country);
console.log('Org:', info.org);`,
  },
  {
    name: 'Screenshot',
    description: 'Navigate to a page and take a screenshot',
    code: `await page.goto('https://news.ycombinator.com');
await page.waitForTimeout(1000);
console.log('Page loaded:', await page.title());
console.log('Look at the VNC viewer to see the page!');`,
  },
  {
    name: 'Extract Links',
    description: 'Extract all links from a page',
    code: `await page.goto('https://news.ycombinator.com');
const links = await page.evaluate(() => {
  return Array.from(document.querySelectorAll('.titleline a'))
    .slice(0, 10)
    .map(a => ({ text: a.textContent, href: a.href }));
});
console.log('Top 10 Hacker News links:');
links.forEach((link, i) => {
  console.log((i + 1) + '. ' + link.text);
  console.log('   ' + link.href);
});`,
  },
  {
    name: 'Fill Form',
    description: 'Navigate to a search engine and perform a search',
    code: `await page.goto('https://duckduckgo.com');
await page.waitForTimeout(1000);
await page.fill('[name="q"]', 'Playwright browser automation');
await page.keyboard.press('Enter');
await page.waitForTimeout(2000);
console.log('Search results page:', await page.title());
console.log('Check the VNC viewer to see the results!');`,
  },
  {
    name: 'Read Article',
    description: 'Extract a news article as clean markdown using page.getContent()',
    code: `await page.goto('https://en.wikipedia.org/wiki/Web_scraping');
await page.waitForTimeout(1000);
const { title, content, url } = await page.getContent({ format: 'markdown', scope: 'article' });
console.log('Title:', title);
console.log('URL:', url);
console.log('');
console.log(content.substring(0, 1500));
console.log('...');
console.log('');
console.log('Total length:', content.length, 'chars');`,
  },
  {
    name: 'Compare Formats',
    description: 'Show the same page in markdown, HTML, and JSON formats',
    code: `await page.goto('https://example.com');
await page.waitForTimeout(500);

const md = await page.getContent({ format: 'markdown' });
console.log('=== MARKDOWN (' + md.content.length + ' chars) ===');
console.log(md.content);
console.log('');

const html = await page.getContent({ format: 'html' });
console.log('=== HTML (' + html.content.length + ' chars) ===');
console.log(html.content.substring(0, 500));
console.log('...');
console.log('');

const json = await page.getContent({ format: 'json' });
const parsed = JSON.parse(json.content);
console.log('=== JSON keys ===');
console.log(Object.keys(parsed).join(', '));
console.log('Title:', parsed.title);
console.log('Excerpt:', parsed.excerpt);`,
  },
  {
    name: 'Link Discovery',
    description: 'Extract and categorize all links from a page',
    code: `await page.goto('https://news.ycombinator.com');
await page.waitForTimeout(1000);
const { content } = await page.getContent({ format: 'links' });
const links = JSON.parse(content);
console.log('Page:', links.title);
console.log('Found', links.links.length, 'unique links');
console.log('');

const domains = {};
for (const link of links.links) {
  try {
    const host = new URL(link.url).hostname;
    domains[host] = (domains[host] || 0) + 1;
  } catch {}
}
const sorted = Object.entries(domains).sort((a, b) => b[1] - a[1]).slice(0, 10);
console.log('Top 10 domains:');
sorted.forEach(([domain, count]) => {
  console.log('  ' + count + 'x ' + domain);
});

console.log('');
console.log('External links:');
links.links
  .filter(l => !l.url.includes('ycombinator.com'))
  .slice(0, 15)
  .forEach((l, i) => {
    const label = l.title || '(no title)';
    console.log((i + 1) + '. ' + label.substring(0, 60));
    console.log('   ' + l.url);
  });`,
  },
  {
    name: 'Search & Extract',
    description: 'Search DuckDuckGo and extract results as markdown',
    code: `await page.goto('https://duckduckgo.com');
await page.waitForTimeout(1000);
await page.fill('[name="q"]', 'latest javascript frameworks 2025');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
console.log('Search:', await page.title());
console.log('');

const { content } = await page.getContent({ format: 'markdown', scope: 'full' });
console.log(content.substring(0, 2000));`,
  },
];
