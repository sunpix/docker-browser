/**
 * Cookie Consent Emulation
 * Emulates the "I Still Don't Care About Cookies" extension in Playwright BrowserContexts.
 * Reads extension assets from disk so updates to the extension are picked up on restart.
 *
 * Three layers:
 *  1. CSS injection — common.css + site-specific CSS from rules.js
 *  2. JS handlers — click/cookie/storage/google handlers from data/js/*.js
 *  3. URL blocking — block cookie-consent network requests via context.route()
 */

import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import vm from 'vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT_DIR = join(__dirname, '../../extensions/istilldontcareaboutcookies');

// Loaded at init()
let commonCSS = '';
let rules = {};
let commons = {};
let commonJSHandlers = {};
let blockUrls = {};
let handlerScripts = {}; // { "0_defaultClickHandler": "...", ... }
let urlBlockPatterns = []; // flattened list of { pattern, excludes }
let domainBlockPatterns = {}; // domain -> [{ pattern, excludes }]
let cachedCSSScript = '';
let cachedHandlerScripts = []; // { script: string, handlerKey: string }
let initDone = false;

/**
 * Evaluate rules.js source code and extract its exported variables.
 * The file uses ES `export` syntax but lives outside an ESM package,
 * so we replace the export line with assignments to a shared object.
 */
function evalRulesModule(source) {
  // Replace the ES export at the end with assignments
  const modified = source.replace(
    /export\s*\{[^}]*\}\s*;?\s*$/,
    ''
  );
  const sandbox = {};
  const script = new vm.Script(modified + '\n;({blockUrls, rules, commons, commonJSHandlers})');
  return script.runInNewContext(sandbox);
}

/**
 * Initialize — loads rules.js via dynamic import and reads handler JS files.
 * Called automatically on first applyToContext(), or can be called explicitly at startup.
 */
export async function initAsync() {
  if (initDone) return;

  try {
    // 1. Load common CSS
    commonCSS = readFileSync(join(EXT_DIR, 'data/css/common.css'), 'utf-8');

    // 2. Load rules.js — it uses ES `export` syntax but lives in a non-ESM directory,
    //    so we read the source, strip the export line, and evaluate it.
    const rulesSource = readFileSync(join(EXT_DIR, 'data/rules.js'), 'utf-8');
    const rulesExports = evalRulesModule(rulesSource);
    rules = rulesExports.rules;
    commons = rulesExports.commons;
    commonJSHandlers = rulesExports.commonJSHandlers;
    blockUrls = rulesExports.blockUrls;

    // 3. Load JS handler files
    const handlerNames = Object.values(commonJSHandlers);
    for (const name of handlerNames) {
      try {
        handlerScripts[name] = readFileSync(join(EXT_DIR, `data/js/${name}.js`), 'utf-8');
      } catch (err) {
        console.warn(`[CookieConsent] Could not load handler ${name}.js:`, err.message);
      }
    }
    // Also load embedsHandler
    try {
      handlerScripts['embedsHandler'] = readFileSync(join(EXT_DIR, 'data/js/embedsHandler.js'), 'utf-8');
    } catch {}

    // 4. Build URL block patterns from blockUrls (rules.js only — NOT rules.json,
    //    which is for Chrome's declarativeNetRequest engine and has initiatorDomains
    //    restrictions we can't replicate via context.route())
    buildBlockPatterns();

    // 5. Pre-build init scripts (cached for reuse across contexts)
    cachedCSSScript = buildCSSInitScript();
    cachedHandlerScripts = buildHandlerInitScripts();

    initDone = true;
    console.log(`[CookieConsent] Loaded: ${Object.keys(rules).length} domain rules, ${Object.keys(handlerScripts).length} JS handlers, ${urlBlockPatterns.length} common URL block patterns, ${Object.keys(domainBlockPatterns).length} domain-specific block patterns`);
  } catch (err) {
    console.error('[CookieConsent] Failed to initialize:', err);
  }
}

/**
 * Build flat lists of URL patterns to block from blockUrls structure.
 * blockUrls has: { common: [...], common_groups: { cookie: [...], gdpr: [...], consent: [...], ... }, "domain.com": [...] }
 */
function buildBlockPatterns() {
  urlBlockPatterns = [];
  domainBlockPatterns = {};

  // Common patterns (apply to all domains)
  if (blockUrls.common) {
    for (const entry of blockUrls.common) {
      urlBlockPatterns.push({
        pattern: entry.r,
        excludes: entry.e || null,
        includeQuery: entry.q || false,
      });
    }
  }

  // Common groups (also apply to all domains)
  if (blockUrls.common_groups) {
    for (const group of Object.values(blockUrls.common_groups)) {
      for (const entry of group) {
        urlBlockPatterns.push({
          pattern: entry.r,
          excludes: entry.e || null,
          includeQuery: entry.q || false,
        });
      }
    }
  }

  // Domain-specific patterns (under blockUrls.specific)
  if (blockUrls.specific) {
    for (const [domain, patterns] of Object.entries(blockUrls.specific)) {
      if (Array.isArray(patterns)) {
        domainBlockPatterns[domain] = patterns;
      }
    }
  }
}

/**
 * Check if a URL should be blocked.
 * @param {string} url - The full request URL
 * @param {string} pageHost - The hostname of the page making the request
 * @returns {boolean}
 */
function shouldBlockUrl(url, pageHost) {
  // Strip the hostname from the page host for matching
  const cleanHost = pageHost.replace(/^www?\d*\./i, '');

  // Check domain-specific patterns first (simple string array)
  const domainPatterns = domainBlockPatterns[cleanHost];
  if (domainPatterns) {
    for (const pattern of domainPatterns) {
      if (url.includes(pattern)) return true;
    }
  }
  // Also check parent domain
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

  // Check common patterns
  for (const { pattern, excludes, includeQuery } of urlBlockPatterns) {
    // Check URL against pattern (strip query string unless includeQuery)
    const urlToCheck = includeQuery ? url : url.split('?')[0];
    if (urlToCheck.includes(pattern)) {
      // Check excludes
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

/**
 * Build the CSS init script that injects common.css and site-specific CSS.
 */
function buildCSSInitScript() {
  // Serialize rules and commons into the script so the browser-side code
  // can look up the current hostname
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

    // Always inject common CSS (matches extension behavior — doTheMagic always injects it)
    injectCSS(commonCSS);

    // Site-specific CSS always applies (it targets exact elements the extension knows about)
    let rule = rules[hostname];

    // Try parent domains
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

  // Apply immediately if document is ready, otherwise wait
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

/**
 * Build per-handler init scripts. Each handler gets a script that checks
 * the hostname against rules and only executes if applicable.
 * The handler code runs unmodified (not wrapped in a function) so IIFEs
 * and setInterval patterns work exactly as in the extension.
 */
function buildHandlerInitScripts() {
  // Build rules mapping: handlerKey -> [list of domains]
  const handlerDomains = {};
  for (const [domain, rule] of Object.entries(rules)) {
    if (rule.j === undefined) continue;
    const key = String(rule.j);
    if (!handlerDomains[key]) handlerDomains[key] = [];
    handlerDomains[key].push(domain);
  }

  const scripts = [];

  // For each handler, build a self-contained init script
  for (const [key, handlerName] of Object.entries(commonJSHandlers)) {
    const code = handlerScripts[handlerName];
    if (!code) continue;

    const domains = handlerDomains[key] || [];
    const domainsJson = JSON.stringify(domains);

    // Strip chrome.runtime calls
    const cleanCode = code
      .replace(/chrome\.runtime\.sendMessage\([^)]*\);?/g, '/* no-op */')
      .replace(/typeof chrome\s*==\s*"object"\s*&&\s*chrome\.runtime/g, 'false');

    const script = `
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
`;
    scripts.push(script);
  }

  // Default click handler runs on ALL domains that don't have a specific handler
  const allHandledDomains = Object.values(handlerDomains).flat();
  const defaultCode = handlerScripts['0_defaultClickHandler'];
  if (defaultCode) {
    const cleanDefault = defaultCode
      .replace(/chrome\.runtime\.sendMessage\([^)]*\);?/g, '/* no-op */')
      .replace(/typeof chrome\s*==\s*"object"\s*&&\s*chrome\.runtime/g, 'false');

    const allHandledJson = JSON.stringify(allHandledDomains);
    const defaultScript = `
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

  // Only run default handler if no specific handler matched
  if (_idcac_matchDomain(_idcac_hostname, _idcac_handled)) return;

  ${cleanDefault}
})();
`;
    scripts.push(defaultScript);
  }

  // Embeds handler always runs
  const embedsCode = handlerScripts['embedsHandler'];
  if (embedsCode) {
    const cleanEmbeds = embedsCode
      .replace(/chrome\.runtime\.sendMessage\([^)]*\);?/g, '/* no-op */')
      .replace(/typeof chrome\s*==\s*"object"\s*&&\s*chrome\.runtime/g, 'false');
    scripts.push(cleanEmbeds);
  }

  return scripts;
}

/**
 * Apply cookie consent emulation to a Playwright BrowserContext.
 * Injects CSS, JS handlers, and URL blocking routes.
 * @param {import('playwright-core').BrowserContext} context
 */
export async function applyToContext(context) {
  if (!initDone) {
    await initAsync();
  }
  if (!initDone) {
    console.warn('[CookieConsent] Not initialized, skipping context setup');
    return;
  }

  try {
    // 1. Inject CSS (runs before page content loads)
    await context.addInitScript(cachedCSSScript);

    // 2. Inject JS handlers (one per handler type)
    for (const script of cachedHandlerScripts) {
      await context.addInitScript(script);
    }

    // 3. Set up URL blocking via route
    await context.route('**/*', (route) => {
      const request = route.request();
      const resourceType = request.resourceType();

      // Only check relevant resource types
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

  } catch (err) {
    console.error('[CookieConsent] Error applying to context:', err.message);
  }
}

