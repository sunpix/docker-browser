/**
 * Browser Manager Service
 * Manages multiple browser instances with independent profiles
 */

import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import path from 'path';
import fs from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';
import { BROWSER_CONFIG } from '../config/browser.mjs';
import { startVncSession, stopVncSession, getVncSession } from './vncLifecycle.mjs';

const execAsync = promisify(exec);

// Enable stealth plugin for anti-detection
puppeteer.use(StealthPlugin());

// Store for active browser instances
const browsers = new Map();

/**
 * Apply stealth measures to a page
 * @param {Page} page - Puppeteer page object
 * @param {string} userAgent - Optional custom user agent
 */
export async function applyStealthToPage(page, userAgent = null) {
  // Set realistic user agent
  if (userAgent) {
    await page.setUserAgent(userAgent);
  } else {
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );
  }

  // Additional stealth measures - run on every page navigation
  await page.evaluateOnNewDocument(() => {
    // Override navigator.webdriver
    Object.defineProperty(navigator, 'webdriver', {
      get: () => false,
    });

    // Override navigator properties
    Object.defineProperty(navigator, 'plugins', {
      get: () => [1, 2, 3, 4, 5],
    });

    Object.defineProperty(navigator, 'languages', {
      get: () => ['en-US', 'en'],
    });

    // Override chrome runtime
    window.chrome = {
      runtime: {},
    };

    // Override permissions
    const originalQuery = window.navigator.permissions.query;
    window.navigator.permissions.query = (parameters) => (
      parameters.name === 'notifications' ?
        Promise.resolve({ state: Notification.permission }) :
        originalQuery(parameters)
    );

    // Add realistic screen properties (consistent values)
    Object.defineProperty(navigator, 'hardwareConcurrency', {
      get: () => 8,
    });

    Object.defineProperty(navigator, 'deviceMemory', {
      get: () => 8,
    });

    // Fix Worker inconsistencies - Use Proxy to intercept Worker creation
    const OriginalWorker = window.Worker;
    const workerHandler = {
      construct(target, args) {
        const [scriptURL, options] = args;

        // Convert URL to string
        let url = scriptURL;
        if (scriptURL instanceof URL) {
          url = scriptURL.href;
        }

        // Create the injection script
        const injectionCode = `
// Stealth worker overrides - must run before any other code
(function() {
  const descriptorOverrides = {
    hardwareConcurrency: { value: 8 },
    deviceMemory: { value: 8 },
    webdriver: { value: false },
    languages: { value: Object.freeze(['en-US', 'en']) },
    language: { value: 'en-US' },
    platform: { value: 'Win32' },
    userAgent: { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }
  };

  Object.keys(descriptorOverrides).forEach(key => {
    Object.defineProperty(self.navigator, key, {
      ...descriptorOverrides[key],
      writable: false,
      enumerable: true,
      configurable: true
    });
  });
})();

// Now load the original worker script
`;

        // Handle both URL and inline scripts
        if (url.startsWith('blob:') || url.startsWith('data:') || url.startsWith('http')) {
          // For external/blob URLs, prepend our injection code
          const modifiedScript = injectionCode + `importScripts("${url}");`;
          const blob = new Blob([modifiedScript], { type: 'application/javascript' });
          const newURL = URL.createObjectURL(blob);

          const worker = new target(newURL, options);

          // Clean up
          URL.revokeObjectURL(newURL);
          return worker;
        } else {
          // For inline code (string), wrap it
          const modifiedScript = injectionCode + url;
          const blob = new Blob([modifiedScript], { type: 'application/javascript' });
          const newURL = URL.createObjectURL(blob);

          const worker = new target(newURL, options);

          // Clean up
          URL.revokeObjectURL(newURL);
          return worker;
        }
      }
    };

    window.Worker = new Proxy(OriginalWorker, workerHandler);

    // Also ensure consistent platform
    Object.defineProperty(navigator, 'platform', {
      get: () => 'Win32',
    });

    // Override userAgentData with consistent client hints
    Object.defineProperty(navigator, 'userAgentData', {
      get: () => ({
        brands: [
          { brand: 'Google Chrome', version: '131' },
          { brand: 'Chromium', version: '131' },
          { brand: 'Not_A Brand', version: '24' }
        ],
        mobile: false,
        platform: 'Windows',
        getHighEntropyValues: async (hints) => {
          const values = {
            platform: 'Windows',
            platformVersion: '10.0.0',
            architecture: 'x86',
            model: '',
            uaFullVersion: '131.0.6778.86',
            bitness: '64',
            fullVersionList: [
              { brand: 'Google Chrome', version: '131.0.6778.86' },
              { brand: 'Chromium', version: '131.0.6778.86' },
              { brand: 'Not_A Brand', version: '24.0.0.0' }
            ],
            brands: [
              { brand: 'Google Chrome', version: '131' },
              { brand: 'Chromium', version: '131' },
              { brand: 'Not_A Brand', version: '24' }
            ],
            mobile: false
          };

          if (!hints) return values;

          const result = {};
          hints.forEach(hint => {
            if (values[hint] !== undefined) {
              result[hint] = values[hint];
            }
          });
          return result;
        },
        toJSON: function() {
          return {
            brands: this.brands,
            mobile: this.mobile,
            platform: this.platform
          };
        }
      }),
      configurable: true
    });
  });
}

/**
 * Maximize browser window to fill display (keeping browser chrome visible)
 * @param {number} displayNumber - X display number
 * @param {string} browserId - Browser identifier for logging
 */
async function forceFullscreen(displayNumber, browserId) {
  try {
    // Wait a bit for window to be ready
    await new Promise(resolve => setTimeout(resolve, 1500));

    // Find browser window on the specific display
    const classNames = ['brave', 'Brave-browser', 'chrome', 'Chrome', 'chromium', 'Chromium'];
    let windowId = null;

    for (const className of classNames) {
      try {
        const { stdout } = await execAsync(`DISPLAY=:${displayNumber} xdotool search --class "${className}" 2>/dev/null`);
        const windowIds = stdout.trim().split('\n').filter(id => id);

        if (windowIds.length > 0) {
          // Get the last window (most recently created)
          windowId = windowIds[windowIds.length - 1];
          console.log(`✓ Found window ID ${windowId} for maximizing (${className})`);
          break;
        }
      } catch (err) {
        continue;
      }
    }

    if (!windowId) {
      console.warn(`Could not find window for browser ${browserId} to maximize`);
      return;
    }

    // Maximize window to fill display while keeping browser chrome:
    // 1. Activate the window
    await execAsync(`DISPLAY=:${displayNumber} xdotool windowactivate --sync ${windowId}`).catch(() => {});

    // 2. Move window to position 0,0
    await execAsync(`DISPLAY=:${displayNumber} xdotool windowmove ${windowId} 0 0`).catch(() => {});

    // 3. Resize to fill entire display (1920x1080)
    await execAsync(`DISPLAY=:${displayNumber} xdotool windowsize ${windowId} 1920 1080`).catch(() => {});

    // 4. Maximize using wmctrl (keeps chrome visible, no decorations)
    await execAsync(`DISPLAY=:${displayNumber} wmctrl -i -r ${windowId} -b add,maximized_vert,maximized_horz`).catch(() => {});

    console.log(`✓ Maximized browser ${browserId} on display :${displayNumber} (chrome visible)`);
  } catch (error) {
    console.warn(`Warning: Could not maximize browser for ${browserId}:`, error.message);
  }
}

/**
 * Unlock browser profile by removing stale lock files
 * This prevents "profile is in use" errors when previous instances didn't close cleanly
 * @param {string} userDataDir - Path to user data directory
 */
async function unlockProfile(userDataDir) {
  const lockFiles = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

  for (const lockFile of lockFiles) {
    const lockPath = path.join(userDataDir, lockFile);
    try {
      await fs.unlink(lockPath);
      console.log(`Removed stale lock file: ${lockFile}`);
    } catch (error) {
      // Ignore errors - file might not exist, which is fine
      if (error.code !== 'ENOENT') {
        console.warn(`Warning: Could not remove ${lockFile}:`, error.message);
      }
    }
  }
}

// Browser configuration defaults
// Read from environment, -1 means responsive/dynamic viewport
const browserWindowWidth = parseInt(process.env.BROWSER_WINDOW_WIDTH) || 1920;
const browserWindowHeight = parseInt(process.env.BROWSER_WINDOW_HEIGHT) || 1080;
const defaultViewport = (browserWindowWidth === -1 || browserWindowHeight === -1)
  ? null
  : { width: browserWindowWidth, height: browserWindowHeight };

const defaultBrowserConfig = {
  headless: false,
  viewport: defaultViewport,
  extensions: [],
  userAgent: null,
  timezone: null,
  proxy: null,
  enableVnc: true,
};

/**
 * Create a new browser instance
 * @param {string} browserId - User-defined browser name
 * @param {Object} config - Browser configuration
 * @returns {Promise<Object>} Browser information
 */
export async function createBrowser(browserId, config = {}) {
  if (browsers.has(browserId)) {
    throw new Error(`Browser '${browserId}' already exists`);
  }

  // Merge config with defaults
  const browserConfig = { ...defaultBrowserConfig, ...config };
  
  // Set up user data directory
  const userDataDir = config.userDataDir || path.join('/home/user/.config/chromium', browserId);

  // Ensure directory exists
  await fs.mkdir(userDataDir, { recursive: true });

  // Unlock profile by removing stale lock files
  await unlockProfile(userDataDir);

  // Start VNC session first if enabled (creates dedicated Xvfb display)
  let vncInfo = null;
  if (browserConfig.enableVnc) {
    try {
      console.log(`Starting VNC session for browser '${browserId}'...`);
      vncInfo = await startVncSession(browserId);
      console.log(`✓ VNC session started for '${browserId}' on display :${vncInfo.displayNumber}`);
    } catch (error) {
      console.error(`Failed to start VNC for '${browserId}':`, error);
      throw error; // Fail browser creation if VNC fails
    }
  }

  // Build launch arguments with stealth configurations
  const displayNumber = vncInfo ? vncInfo.displayNumber : 99;
  const launchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    `--display=:${displayNumber}`,

    // Anti-detection measures
    '--disable-blink-features=AutomationControlled',
    '--exclude-switches=enable-automation',
    '--disable-infobars',
    '--disable-web-security',
    '--disable-features=IsolateOrigins,site-per-process',
    '--allow-running-insecure-content',
    '--disable-webgl',
    '--disable-features=VizDisplayCompositor',

    // Realistic browser behavior
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-features=TranslateUI',
    '--disable-ipc-flooding-protection',
    '--disable-hang-monitor',
    '--disable-client-side-phishing-detection',
    '--disable-popup-blocking',
    '--disable-prompt-on-repost',
    '--disable-sync',
    '--disable-features=Translate',

    // Language and localization
    '--lang=en-US',
    '--accept-lang=en-US,en',

    // Media settings
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required'
  ];

  // For VNC-enabled browsers, always use 1920x1080 to match Xvfb display
  if (browserConfig.enableVnc) {
    launchArgs.push('--window-size=1920,1080');
    launchArgs.push('--window-position=0,0');
    launchArgs.push('--start-maximized');
  } else {
    // For non-VNC browsers, use configured viewport or maximized
    if (browserConfig.viewport !== null) {
      launchArgs.push(`--window-size=${browserConfig.viewport.width},${browserConfig.viewport.height}`);
    }
    launchArgs.push('--start-maximized');
  }

  // Add proxy if specified
  if (browserConfig.proxy) {
    launchArgs.push(`--proxy-server=${browserConfig.proxy}`);
  }

  // Add extensions
  if (browserConfig.extensions && browserConfig.extensions.length > 0) {
    const extensionPaths = browserConfig.extensions.map(ext => 
      path.join('/home/user/extensions', ext)
    );
    launchArgs.push(`--load-extension=${extensionPaths.join(',')}`);
  }

  try {
    // Launch browser
    const browser = await puppeteer.launch({
      headless: browserConfig.headless,
      args: launchArgs,
      executablePath: '/usr/bin/brave-browser',
      userDataDir: userDataDir,
      ignoreHTTPSErrors: true,
      defaultViewport: browserConfig.viewport
    });

    // Create initial page (tab)
    const pages = await browser.pages();
    let initialPage = pages[0];
    if (!initialPage) {
      initialPage = await browser.newPage();
    }

    // Apply stealth measures to initial page
    await applyStealthToPage(initialPage, browserConfig.userAgent);

    // Set timezone if specified
    if (browserConfig.timezone) {
      await initialPage.evaluateOnNewDocument((tz) => {
        Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
          construct(target, args) {
            args[1] = { ...args[1], timeZone: tz };
            return new target(...args);
          }
        });
      }, browserConfig.timezone);
    }

    // Store browser instance
    const browserInfo = {
      browserId,
      browser,
      userDataDir,
      config: browserConfig,
      tabs: new Map(),
      created: new Date(),
      status: 'running'
    };

    // Add initial tab
    browserInfo.tabs.set('default', {
      tabId: 'default',
      page: initialPage,
      url: 'about:blank',
      title: 'New Tab',
      index: 0,
      active: true,
      created: new Date()
    });

    browsers.set(browserId, browserInfo);

    // Handle browser disconnection
    browser.on('disconnected', () => {
      console.log(`Browser '${browserId}' disconnected`);
      browserInfo.status = 'stopped';
    });

    // Store VNC info if it was started
    if (vncInfo) {
      browserInfo.vncInfo = vncInfo;

      // Force fullscreen on the VNC display (non-blocking)
      forceFullscreen(vncInfo.displayNumber, browserId).catch(err => {
        console.warn(`Failed to force fullscreen for ${browserId}:`, err.message);
      });
    }

    const result = {
      browserId,
      userDataDir,
      status: 'running',
      config: browserConfig,
      created: browserInfo.created
    };

    // Add VNC info if available
    if (vncInfo) {
      result.vnc = {
        enabled: true,
        url: vncInfo.vncUrl,
        displayNumber: vncInfo.displayNumber,
        ports: {
          vnc: vncInfo.vncPort,
          noVnc: vncInfo.noVncPort
        }
      };
    }

    return result;
  } catch (error) {
    console.error(`Failed to create browser '${browserId}':`, error);
    throw error;
  }
}

/**
 * Get browser instance by ID
 * @param {string} browserId - Browser identifier
 * @returns {Object} Browser info or null
 */
export function getBrowser(browserId) {
  return browsers.get(browserId);
}

/**
 * List all active browsers
 * @returns {Array} List of browser information
 */
export async function listBrowsers() {
  const browserList = [];
  
  for (const [browserId, browserInfo] of browsers) {
    const pages = await browserInfo.browser.pages();
    
    // Calculate memory usage (approximate)
    const metrics = await pages[0]?.metrics() || {};
    const memoryMB = Math.round((metrics.JSHeapUsedSize || 0) / 1048576);
    
    browserList.push({
      browserId,
      status: browserInfo.status,
      tabs: browserInfo.tabs.size,
      memory: `${memoryMB}MB`,
      uptime: getUptime(browserInfo.created),
      userDataDir: browserInfo.userDataDir
    });
  }
  
  return browserList;
}

/**
 * Get detailed browser information
 * @param {string} browserId - Browser identifier
 * @returns {Object} Detailed browser information
 */
export async function getBrowserDetails(browserId) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    return null;
  }

  const tabs = Array.from(browserInfo.tabs.values()).map(tab => ({
    tabId: tab.tabId,
    url: tab.url,
    title: tab.title,
    index: tab.index,
    active: tab.active
  }));

  const pages = await browserInfo.browser.pages();
  const metrics = await pages[0]?.metrics() || {};
  const memoryMB = Math.round((metrics.JSHeapUsedSize || 0) / 1048576);

  return {
    browserId,
    status: browserInfo.status,
    userDataDir: browserInfo.userDataDir,
    config: browserInfo.config,
    tabs,
    memory: `${memoryMB}MB`,
    created: browserInfo.created
  };
}

/**
 * Delete browser instance
 * @param {string} browserId - Browser identifier
 * @param {boolean} keepUserData - Whether to preserve user data directory
 * @returns {Promise<Object>} Deletion result
 */
export async function deleteBrowser(browserId, keepUserData = false) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  try {
    // Stop VNC session if it exists
    const vncSession = getVncSession(browserId);
    if (vncSession) {
      console.log(`Stopping VNC session for browser '${browserId}'...`);
      await stopVncSession(browserId);
      console.log(`✓ VNC session stopped for '${browserId}'`);
    }

    // Close browser
    await browserInfo.browser.close();

    // Remove from store
    browsers.delete(browserId);

    // Delete user data directory if requested (note the logic is inverted)
    let userDataDeleted = false;
    if (!keepUserData && browserInfo.userDataDir) {
      try {
        await fs.rm(browserInfo.userDataDir, { recursive: true, force: true });
        userDataDeleted = true;
      } catch (error) {
        console.error(`Failed to delete user data for '${browserId}':`, error);
      }
    }

    // When keepUserData is true, userDataDeleted should be false
    // When keepUserData is false, userDataDeleted should be true (if successful)
    return {
      message: `Browser '${browserId}' terminated`,
      userDataDeleted: !keepUserData && userDataDeleted,
      vncStopped: vncSession !== null
    };
  } catch (error) {
    console.error(`Failed to delete browser '${browserId}':`, error);
    throw error;
  }
}

/**
 * Restart browser instance
 * @param {string} browserId - Browser identifier
 * @returns {Promise<Object>} Browser information
 */
export async function restartBrowser(browserId) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const { config, userDataDir } = browserInfo;
  
  // Delete browser but keep user data
  await deleteBrowser(browserId, true);
  
  // Recreate with same config
  return await createBrowser(browserId, { ...config, userDataDir });
}

/**
 * Clear browser data by deleting user data directory and restarting browser
 * @param {string} browserId - Browser identifier
 * @param {Object} options - Unused, for backwards compatibility
 * @returns {Promise<Object>} Clear result
 */
export async function clearBrowserData(browserId, options = {}) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const { config, userDataDir } = browserInfo;

  try {
    // Close browser
    await browserInfo.browser.close();

    // Remove from store
    browsers.delete(browserId);

    // Delete user data directory
    let userDataDeleted = false;
    if (userDataDir) {
      try {
        await fs.rm(userDataDir, { recursive: true, force: true });
        userDataDeleted = true;
      } catch (error) {
        console.error(`Failed to delete user data for '${browserId}':`, error);
        throw new Error(`Failed to delete user data: ${error.message}`);
      }
    }

    // Recreate browser with same config (fresh user data dir)
    const result = await createBrowser(browserId, config);

    return {
      message: `Browser '${browserId}' cleared and restarted`,
      userDataDeleted,
      ...result
    };
  } catch (error) {
    console.error(`Failed to clear browser '${browserId}':`, error);
    throw error;
  }
}

/**
 * Get browser status
 * @param {string} browserId - Browser identifier
 * @returns {Object} Browser status
 */
export async function getBrowserStatus(browserId) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    return null;
  }

  try {
    // Check if browser is still connected
    const pages = await browserInfo.browser.pages();
    const isHealthy = pages && pages.length > 0;
    
    // Get metrics
    const metrics = await pages[0]?.metrics() || {};
    const memoryMB = Math.round((metrics.JSHeapUsedSize || 0) / 1048576);
    
    // Count active tabs
    const activeTabs = Array.from(browserInfo.tabs.values()).filter(tab => tab.active).length;
    
    return {
      browserId,
      status: browserInfo.status,
      healthy: isHealthy,
      tabs: browserInfo.tabs.size,
      activeTabs,
      memory: `${memoryMB}MB`,
      cpu: 'N/A', // Would need system metrics
      uptime: getUptime(browserInfo.created)
    };
  } catch (error) {
    return {
      browserId,
      status: 'error',
      healthy: false,
      error: error.message
    };
  }
}

/**
 * Get all browser instances
 * @returns {Map} All browser instances
 */
export function getAllBrowsers() {
  return browsers;
}

/**
 * Clear all browsers
 * @returns {Promise<void>}
 */
export async function clearAllBrowsers() {
  const browserIds = Array.from(browsers.keys());
  
  for (const browserId of browserIds) {
    try {
      await deleteBrowser(browserId);
    } catch (error) {
      console.error(`Failed to delete browser '${browserId}':`, error);
    }
  }
}

/**
 * Helper: Calculate uptime
 * @param {Date} startTime - Start time
 * @returns {string} Formatted uptime
 */
function getUptime(startTime) {
  const uptimeMs = Date.now() - startTime.getTime();
  const hours = Math.floor(uptimeMs / 3600000);
  const minutes = Math.floor((uptimeMs % 3600000) / 60000);
  
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

export default {
  createBrowser,
  getBrowser,
  listBrowsers,
  getBrowserDetails,
  deleteBrowser,
  restartBrowser,
  clearBrowserData,
  getBrowserStatus,
  getAllBrowsers,
  clearAllBrowsers
};