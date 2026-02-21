/**
 * Script Runner
 * Executes user-provided Playwright scripts against the local browser via CDP.
 * Uses sessionManager for isolated BrowserContexts per session.
 * Scripts run in a sandboxed vm context with no access to Node.js internals.
 */

import vm from 'vm';
import { getContent as extractContent } from './contentExtractor.mjs';
import { getOrCreateContext } from './sessionManager.mjs';
import { wrapPage } from './pageWrapper.mjs';

/**
 * Static analysis: reject code containing escape patterns that vm can't block at runtime.
 * @param {string} code
 */
function validateCode(code) {
  const blocked = [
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

/**
 * Run a Playwright script against the browser.
 * The script has access to: page, console.log
 * @param {string} code - JavaScript code to execute
 * @param {number} timeoutMs - Max execution time (default 30s)
 * @param {string} [sessionId='default'] - Session to run in
 * @param {string} tenantId - Tenant identifier
 * @returns {{ output: string[], error: string|null, duration: number }}
 */
export async function runScript(code, timeoutMs = 30000, sessionId = 'default', tenantId, opts = {}) {
  const output = [];
  const startTime = Date.now();
  let page = null;

  // Custom console that captures output
  const log = (...args) => {
    output.push(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' '));
  };

  try {
    const { context } = await getOrCreateContext(tenantId, sessionId, opts);

    // Create a new page for this script execution
    const rawPage = await context.newPage();
    page = rawPage;

    // Content extraction helper — returns same shape as client library CDP response
    const getContent = async ({ format = 'markdown', scope = 'article' } = {}) => {
      const result = await extractContent(rawPage, { format, scope });
      const url = rawPage.url();
      const title = await rawPage.title();
      return {
        content: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
        format, scope, url, title,
      };
    };

    // Wrap page with getContent — matches client library API (page.getContent())
    const wrappedPage = wrapPage(rawPage, {
      async getContent(page, options = {}) { return getContent(options); },
    });

    // Static analysis — block dangerous patterns
    validateCode(code);

    // Build sandboxed context — only safe globals exposed
    const sandbox = {
      page: wrappedPage,
      console: Object.freeze({ log, info: log, warn: log, error: log }),
      getContent,
      setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, timeoutMs)),
      clearTimeout,
    };
    const vmContext = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false },
    });
    const script = new vm.Script(`(async () => { ${code} })()`, {
      filename: 'user-script.js',
      timeout: timeoutMs,
    });

    // Run with timeout
    await Promise.race([
      script.runInContext(vmContext),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Script timed out after ${timeoutMs}ms`)), timeoutMs)),
    ]);

    return {
      output,
      error: null,
      duration: Date.now() - startTime,
    };
  } catch (err) {
    return {
      output,
      error: err.message,
      duration: Date.now() - startTime,
    };
  } finally {
    if (page) {
      try { await page.close(); } catch { /* ignore */ }
    }
  }
}

/**
 * Built-in demo scripts.
 */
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
];
