/**
 * Script Runner
 * Executes user-provided Playwright scripts against the local browser via CDP.
 * Scripts get `browser`, `context`, and `page` pre-configured.
 */

import { chromium } from 'playwright-core';
import { getCdpPort } from './browserLauncher.mjs';

/**
 * Run a Playwright script against the browser.
 * The script has access to: browser, context, page, console.log
 * @param {string} code - JavaScript code to execute
 * @param {number} timeoutMs - Max execution time (default 30s)
 * @returns {{ output: string[], error: string|null, duration: number }}
 */
export async function runScript(code, timeoutMs = 30000) {
  const output = [];
  const startTime = Date.now();
  let browser = null;

  // Custom console that captures output
  const log = (...args) => {
    output.push(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' '));
  };

  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${getCdpPort()}`);
    const context = browser.contexts()[0] || await browser.newContext();
    const page = context.pages()[0] || await context.newPage();

    // Build the async function with script context
    const fn = new Function('browser', 'context', 'page', 'console', `
      return (async () => {
        ${code}
      })();
    `);

    // Run with timeout
    await Promise.race([
      fn(browser, context, page, { log, info: log, warn: log, error: log }),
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
    if (browser) {
      try { browser.close(); } catch { /* ignore */ }
    }
  }
}

/**
 * Built-in demo scripts.
 */
export const DEMO_SCRIPTS = [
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
  return Array.from(document.querySelectorAll('a.titlelink, .titleline a'))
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

// Type in the search box
await page.fill('[name="q"]', 'Playwright browser automation');
await page.keyboard.press('Enter');
await page.waitForTimeout(2000);

console.log('Search results page:', await page.title());
console.log('Check the VNC viewer to see the results!');`,
  },
];
