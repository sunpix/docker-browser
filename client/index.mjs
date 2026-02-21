/**
 * FrontBrowser Client
 * Wraps Playwright's connectOverCDP with custom FrontBrowser methods on Page objects.
 *
 * Usage:
 *   import { FrontBrowser } from 'frontbrowser-client';
 *   const browser = await FrontBrowser.connect('http://localhost:9941?apiKey=...');
 *   const page = await browser.newPage();
 *   await page.goto('https://example.com');
 *   const content = await page.getContent({ format: 'markdown' });
 */

import { chromium } from 'playwright-core';

/** WeakMap to cache CDPSession per real Page object */
const cdpSessions = new WeakMap();

/**
 * Get or create a CDPSession for a page.
 * @param {import('playwright-core').Page} page
 * @returns {Promise<import('playwright-core').CDPSession>}
 */
async function getCdpSession(page) {
  if (cdpSessions.has(page)) return cdpSessions.get(page);
  const session = await page.context().newCDPSession(page);
  cdpSessions.set(page, session);
  return session;
}

/**
 * Custom methods added to Page objects.
 * Each key becomes a method on the proxied page: page.getContent(), etc.
 */
const customMethods = {
  /**
   * Extract page content using server-side processing (Defuddle, markdown conversion).
   * @param {{ format?: 'markdown'|'html'|'json', scope?: 'article'|'full' }} [options]
   * @returns {Promise<{ content: string, format: string, scope: string, url: string, title: string }>}
   */
  async getContent(page, options = {}) {
    const cdp = await getCdpSession(page);
    return cdp.send('FrontBrowser.getContent', options);
  },
};

/**
 * Wrap a Playwright Page with custom FrontBrowser methods.
 * Standard Playwright methods pass through transparently.
 */
function wrapPage(page) {
  return new Proxy(page, {
    get(target, prop) {
      if (prop in customMethods) {
        return (...args) => customMethods[prop](target, ...args);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Wrap a BrowserContext so its page methods return wrapped pages.
 */
function wrapContext(context) {
  return new Proxy(context, {
    get(target, prop) {
      if (prop === 'pages') {
        return () => target.pages().map(wrapPage);
      }
      if (prop === 'newPage') {
        return async (...args) => wrapPage(await target.newPage(...args));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Wrap a Browser so its context/page methods return wrapped objects.
 */
function wrapBrowser(browser) {
  return new Proxy(browser, {
    get(target, prop) {
      if (prop === 'contexts') {
        return () => target.contexts().map(wrapContext);
      }
      if (prop === 'newContext') {
        return async (...args) => wrapContext(await target.newContext(...args));
      }
      if (prop === 'newPage') {
        return async (...args) => wrapPage(await target.newPage(...args));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * FrontBrowser client — connect to a FrontBrowser instance.
 */
export const FrontBrowser = {
  /**
   * Connect to a FrontBrowser CDP proxy.
   * Returns a wrapped Playwright Browser with custom methods on pages.
   *
   * @param {string} endpointURL - e.g. 'http://localhost:9941?apiKey=...'
   * @param {object} [options] - Playwright connectOverCDP options
   * @returns {Promise<import('playwright-core').Browser>}
   */
  async connect(endpointURL, options = {}) {
    const browser = await chromium.connectOverCDP(endpointURL, options);
    return wrapBrowser(browser);
  },
};

export default FrontBrowser;
