/**
 * Script Runner
 * Executes user-provided Playwright scripts against the local browser via CDP.
 * Maintains a single persistent CDP connection and creates new pages for each script.
 */

import { chromium } from 'playwright-core';
import { getCdpPort } from './browserLauncher.mjs';
import { runAiTask } from './aiAgent.mjs';
import { getContent as extractContent } from './contentExtractor.mjs';

let persistentBrowser = null;
let connecting = false;

/**
 * Get or establish the persistent Playwright CDP connection.
 * Reuses a single connection for all script executions.
 */
export async function ensureConnection() {
  if (persistentBrowser?.isConnected()) return persistentBrowser;

  // Avoid multiple simultaneous connection attempts
  if (connecting) {
    const start = Date.now();
    while (connecting && Date.now() - start < 15000) {
      await new Promise(r => setTimeout(r, 100));
    }
    if (persistentBrowser?.isConnected()) return persistentBrowser;
    throw new Error('Connection attempt timed out');
  }

  connecting = true;
  try {
    console.log('Establishing persistent CDP connection for script runner...');
    persistentBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${getCdpPort()}`, {
      timeout: 10000,
    });
    persistentBrowser.on('disconnected', () => {
      console.log('Script runner CDP connection lost, will reconnect on next run');
      persistentBrowser = null;
    });
    console.log('Script runner CDP connection established');
    return persistentBrowser;
  } catch (err) {
    persistentBrowser = null;
    throw new Error(`Failed to connect to browser CDP: ${err.message}`);
  } finally {
    connecting = false;
  }
}

/**
 * Disconnect the persistent connection (called on shutdown).
 */
export function disconnectScriptRunner() {
  if (persistentBrowser) {
    try { persistentBrowser.close(); } catch { /* ignore */ }
    persistentBrowser = null;
  }
}

/**
 * Run a Playwright script against the browser.
 * The script has access to: page, console.log
 * @param {string} code - JavaScript code to execute
 * @param {number} timeoutMs - Max execution time (default 30s)
 * @returns {{ output: string[], error: string|null, duration: number }}
 */
export async function runScript(code, timeoutMs = 30000) {
  const output = [];
  const startTime = Date.now();
  let page = null;

  // Custom console that captures output
  const log = (...args) => {
    output.push(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' '));
  };

  try {
    const browser = await ensureConnection();
    const context = browser.contexts()[0];

    if (!context) {
      throw new Error('No browser context available');
    }

    // Create a new page for this script execution
    page = await context.newPage();

    // AI helper: natural language browser control
    const ai = async (instruction, opts = {}) => {
      log(`[AI] Running: "${instruction}"`);
      const result = await runAiTask(page, instruction, opts);
      if (result.error) log(`[AI] Error: ${result.error}`);
      if (result.steps) {
        result.steps.forEach(s => log(`[AI] ${s.action}: ${typeof s.result === 'string' ? s.result : JSON.stringify(s.result)}`));
      }
      log(`[AI] Completed in ${result.duration}ms (cached: ${result.cached})`);
      return result.result;
    };

    // Content extraction helper bound to current page
    const getContent = (opts) => extractContent(page, opts);

    // Build the async function with script context
    const fn = new Function('page', 'console', 'ai', 'getContent', `
      return (async () => {
        ${code}
      })();
    `);

    // Run with timeout
    await Promise.race([
      fn(page, { log, info: log, warn: log, error: log }, ai, getContent),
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
  {
    name: 'AI: Extract Links',
    description: 'Use AI to extract links from Hacker News (requires OPENAI_API_KEY)',
    code: `await page.goto('https://news.ycombinator.com');
const links = await ai('extract the top 10 article titles and their URLs');
console.log(JSON.stringify(links, null, 2));`,
  },
  {
    name: 'AI: Search & Extract',
    description: 'Use AI to search DuckDuckGo and get results (requires OPENAI_API_KEY)',
    code: `await page.goto('https://duckduckgo.com');
await ai('search for "Playwright browser automation"');
const results = await ai('extract the top 5 search result titles and URLs');
console.log(JSON.stringify(results, null, 2));`,
  },
];
