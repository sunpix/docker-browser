import type { Page } from 'playwright-core';

/**
 * Page Wrapper
 * Wraps a Playwright Page with custom methods via Proxy.
 * Shared between the client library and the server-side script runner.
 */
export function wrapPage(
  page: Page,
  customMethods: Record<string, (page: Page, ...args: unknown[]) => unknown>
): Page {
  return new Proxy(page, {
    get(target: Page, prop: string | symbol): unknown {
      if (typeof prop === 'string' && prop in customMethods) {
        return (...args: unknown[]) => customMethods[prop](target, ...args);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
