/**
 * Browser Manager Service
 * Manages multiple browser instances with independent profiles
 */

import puppeteer from 'puppeteer';
import path from 'path';
import fs from 'fs/promises';
import { BROWSER_CONFIG } from '../config/browser.mjs';
import { startVncSession, stopVncSession, getVncSession } from './vncLifecycle.mjs';

// Store for active browser instances
const browsers = new Map();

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

  // Build launch arguments
  const launchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--display=:99'
  ];

  // Add window size if viewport is specified (not dynamic)
  if (browserConfig.viewport !== null) {
    launchArgs.push(`--window-size=${browserConfig.viewport.width},${browserConfig.viewport.height}`);
  } else {
    // For dynamic viewport, start maximized UNLESS VNC is enabled
    // VNC with -sid requires specific window size for grid layout
    if (!browserConfig.enableVnc) {
      launchArgs.push('--start-maximized');
    } else {
      // For VNC: use grid tile size (2x2 grid on 1920x1080 display)
      launchArgs.push('--window-size=960,540');
    }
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

    // Set user agent if specified
    if (browserConfig.userAgent) {
      await initialPage.setUserAgent(browserConfig.userAgent);
    }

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

    // Start VNC session if enabled
    let vncInfo = null;
    if (browserConfig.enableVnc) {
      try {
        console.log(`Starting VNC session for browser '${browserId}'...`);
        vncInfo = await startVncSession(browserId, browser);
        browserInfo.vncInfo = vncInfo;
        console.log(`✓ VNC session started for '${browserId}': ${vncInfo.vncUrl}`);
      } catch (error) {
        console.error(`Failed to start VNC for '${browserId}':`, error);
        // Don't fail browser creation if VNC fails
        // Just log the error
      }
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
        windowId: vncInfo.windowId,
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