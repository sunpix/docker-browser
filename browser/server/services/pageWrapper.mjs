/**
 * Page Wrapper
 * Wraps a Playwright Page with custom methods via Proxy.
 * Shared between the client library and the server-side script runner.
 *
 * @param {import('playwright-core').Page} page
 * @param {Record<string, (page, ...args) => any>} customMethods
 * @returns {import('playwright-core').Page}
 */
export function wrapPage(page, customMethods) {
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
