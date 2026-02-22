/**
 * Cookie Consent Emulation
 * Emulates the "I Still Don't Care About Cookies" extension in Playwright BrowserContexts.
 */

import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';
import { createLogger } from './logger.js';
import type { BrowserContext } from 'playwright-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const log = createLogger('CookieConsent');
const EXT_DIR = join(__dirname, '../../extensions/istilldontcareaboutcookies');

let commonCSS = '';
let rules: Record<string, any> = {};
let commons: Record<string, any> = {};
let commonJSHandlers: Record<string, string> = {};
let blockUrls: any = {};
let handlerScripts: Record<string, string> = {};
let urlBlockPatterns: Array<{ pattern: string; excludes: string[] | null; includeQuery: boolean }> = [];
let domainBlockPatterns: Record<string, string[]> = {};
let cachedCSSScript = '';
let cachedHandlerScripts: string[] = [];
let initDone = false;

function evalRulesModule(source: string): any {
  const modified = source.replace(
    /export\s*\{[^}]*\}\s*;?\s*$/,
    ''
  );
  const sandbox = {};
  const script = new vm.Script(modified + '\n;({blockUrls, rules, commons, commonJSHandlers})');
  return script.runInNewContext(sandbox);
}

export async function initAsync(): Promise<void> {
  if (initDone) return;

  try {
    commonCSS = readFileSync(join(EXT_DIR, 'data/css/common.css'), 'utf-8');

    const rulesSource = readFileSync(join(EXT_DIR, 'data/rules.js'), 'utf-8');
    const rulesExports = evalRulesModule(rulesSource);
    rules = rulesExports.rules;
    commons = rulesExports.commons;
    commonJSHandlers = rulesExports.commonJSHandlers;
    blockUrls = rulesExports.blockUrls;

    const handlerNames = Object.values(commonJSHandlers);
    for (const name of handlerNames) {
      try {
        handlerScripts[name] = readFileSync(join(EXT_DIR, `data/js/${name}.js`), 'utf-8');
      } catch (err: any) {
        log.warn(`Could not load handler ${name}.js:`, err.message);
      }
    }
    try {
      handlerScripts['embedsHandler'] = readFileSync(join(EXT_DIR, 'data/js/embedsHandler.js'), 'utf-8');
    } catch {}

    buildBlockPatterns();
    cachedCSSScript = buildCSSInitScript();
    cachedHandlerScripts = buildHandlerInitScripts();

    initDone = true;
    log.info(`Loaded: ${Object.keys(rules).length} domain rules, ${Object.keys(handlerScripts).length} JS handlers, ${urlBlockPatterns.length} common URL block patterns, ${Object.keys(domainBlockPatterns).length} domain-specific block patterns`);
  } catch (err) {
    log.error('Failed to initialize:', err);
  }
}

function buildBlockPatterns(): void {
  urlBlockPatterns = [];
  domainBlockPatterns = {};

  if (blockUrls.common) {
    for (const entry of blockUrls.common) {
      urlBlockPatterns.push({
        pattern: entry.r,
        excludes: entry.e || null,
        includeQuery: entry.q || false,
      });
    }
  }

  if (blockUrls.common_groups) {
    for (const group of Object.values(blockUrls.common_groups) as any[]) {
      for (const entry of group) {
        urlBlockPatterns.push({
          pattern: entry.r,
          excludes: entry.e || null,
          includeQuery: entry.q || false,
        });
      }
    }
  }

  if (blockUrls.specific) {
    for (const [domain, patterns] of Object.entries(blockUrls.specific)) {
      if (Array.isArray(patterns)) {
        domainBlockPatterns[domain] = patterns;
      }
    }
  }
}

function shouldBlockUrl(url: string, pageHost: string): boolean {
  const cleanHost = pageHost.replace(/^www?\d*\./i, '');

  const domainPatterns = domainBlockPatterns[cleanHost];
  if (domainPatterns) {
    for (const pattern of domainPatterns) {
      if (url.includes(pattern)) return true;
    }
  }
  const parts = cleanHost.split('.');
  if (parts.length > 2) {
    const parentHost = parts.slice(1).join('.');
    const parentPatterns = domainBlockPatterns[parentHost];
    if (parentPatterns) {
      for (const pattern of parentPatterns) {
        if (url.includes(pattern)) return true;
      }
    }
  }

  for (const { pattern, excludes, includeQuery } of urlBlockPatterns) {
    const urlToCheck = includeQuery ? url : url.split('?')[0];
    if (urlToCheck.includes(pattern)) {
      if (excludes) {
        let excluded = false;
        for (const exc of excludes) {
          if (cleanHost === exc || cleanHost.endsWith('.' + exc) || url.includes(exc)) {
            excluded = true;
            break;
          }
        }
        if (excluded) continue;
      }
      return true;
    }
  }

  return false;
}

function buildCSSInitScript(): string {
  const rulesJson = JSON.stringify(
    Object.fromEntries(
      Object.entries(rules)
        .filter(([, v]) => v.s !== undefined || v.c !== undefined)
        .map(([k, v]) => [k, { s: v.s, c: v.c }])
    )
  );
  const commonsJson = JSON.stringify(commons);

  return `
(function() {
  const commonCSS = ${JSON.stringify(commonCSS)};
  const rules = ${rulesJson};
  const commons = ${commonsJson};

  function injectCSS(css) {
    if (!css) return;
    const style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-idcac', 'true');
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  function applyCSS() {
    let hostname = document.location.hostname.replace(/^w{2,3}\\d*\\./i, '');
    injectCSS(commonCSS);
    let rule = rules[hostname];
    if (!rule) {
      const parts = hostname.split('.');
      while (!rule && parts.length > 2) {
        parts.shift();
        rule = rules[parts.join('.')];
      }
    }
    if (rule) {
      if (rule.s) injectCSS(rule.s);
      if (rule.c !== undefined && commons[rule.c]) injectCSS(commons[rule.c]);
    }
  }

  if (document.head || document.documentElement) {
    applyCSS();
  } else {
    const observer = new MutationObserver(function() {
      if (document.head || document.documentElement) {
        observer.disconnect();
        applyCSS();
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }
})();
`;
}

function buildHandlerInitScripts(): string[] {
  const handlerDomains: Record<string, string[]> = {};
  for (const [domain, rule] of Object.entries(rules)) {
    if (rule.j === undefined) continue;
    const key = String(rule.j);
    if (!handlerDomains[key]) handlerDomains[key] = [];
    handlerDomains[key].push(domain);
  }

  const scripts: string[] = [];

  for (const [key, handlerName] of Object.entries(commonJSHandlers)) {
    const code = handlerScripts[handlerName];
    if (!code) continue;

    const domains = handlerDomains[key] || [];
    const domainsJson = JSON.stringify(domains);

    const cleanCode = code
      .replace(/chrome\.runtime\.sendMessage\([^)]*\);?/g, '/* no-op */')
      .replace(/typeof chrome\s*==\s*"object"\s*&&\s*chrome\.runtime/g, 'false');

    scripts.push(`
(function() {
  var _idcac_domains = ${domainsJson};
  var _idcac_hostname = document.location.hostname.replace(/^w{2,3}\\d*\\./i, '');

  function _idcac_matchDomain(hostname, domains) {
    if (domains.indexOf(hostname) !== -1) return true;
    var parts = hostname.split('.');
    while (parts.length > 2) {
      parts.shift();
      if (domains.indexOf(parts.join('.')) !== -1) return true;
    }
    return false;
  }

  if (!_idcac_matchDomain(_idcac_hostname, _idcac_domains)) return;

  ${cleanCode}
})();
`);
  }

  const allHandledDomains = Object.values(handlerDomains).flat();
  const defaultCode = handlerScripts['0_defaultClickHandler'];
  if (defaultCode) {
    const cleanDefault = defaultCode
      .replace(/chrome\.runtime\.sendMessage\([^)]*\);?/g, '/* no-op */')
      .replace(/typeof chrome\s*==\s*"object"\s*&&\s*chrome\.runtime/g, 'false');

    const allHandledJson = JSON.stringify(allHandledDomains);
    scripts.push(`
(function() {
  var _idcac_handled = ${allHandledJson};
  var _idcac_hostname = document.location.hostname.replace(/^w{2,3}\\d*\\./i, '');

  function _idcac_matchDomain(hostname, domains) {
    if (domains.indexOf(hostname) !== -1) return true;
    var parts = hostname.split('.');
    while (parts.length > 2) {
      parts.shift();
      if (domains.indexOf(parts.join('.')) !== -1) return true;
    }
    return false;
  }

  if (_idcac_matchDomain(_idcac_hostname, _idcac_handled)) return;

  ${cleanDefault}
})();
`);
  }

  const embedsCode = handlerScripts['embedsHandler'];
  if (embedsCode) {
    const cleanEmbeds = embedsCode
      .replace(/chrome\.runtime\.sendMessage\([^)]*\);?/g, '/* no-op */')
      .replace(/typeof chrome\s*==\s*"object"\s*&&\s*chrome\.runtime/g, 'false');
    scripts.push(cleanEmbeds);
  }

  return scripts;
}

export async function applyToContext(context: BrowserContext): Promise<void> {
  if (!initDone) {
    await initAsync();
  }
  if (!initDone) {
    log.warn('Not initialized, skipping context setup');
    return;
  }

  try {
    await context.addInitScript(cachedCSSScript);

    for (const script of cachedHandlerScripts) {
      await context.addInitScript(script);
    }

    await context.route('**/*', (route) => {
      const request = route.request();
      const resourceType = request.resourceType();

      if (!['script', 'stylesheet', 'xhr', 'fetch', 'image'].includes(resourceType)) {
        return route.continue();
      }

      const url = request.url();
      let pageHost = '';
      try {
        const frame = request.frame();
        pageHost = frame ? new URL(frame.url()).hostname : new URL(url).hostname;
      } catch {
        try { pageHost = new URL(url).hostname; } catch {}
      }

      if (shouldBlockUrl(url, pageHost)) {
        return route.abort('blockedbyclient');
      }

      return route.continue();
    });

  } catch (err: any) {
    log.error('Error applying to context:', err.message);
  }
}
