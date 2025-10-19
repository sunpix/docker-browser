/**
 * Browser Manager Service
 * Manages multiple browser instances with independent profiles
 */

import { connect } from '../lib/puppeteer-real-browser/index.mjs';
import path from 'path';
import fs from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';
import { startVncSession, stopVncSession, getVncSession } from './vncLifecycle.mjs';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const execAsync = promisify(exec);

// Using puppeteer-real-browser (has built-in stealth) + Brave

// Store for active browser instances
const browsers = new Map();

/**
 * Apply stealth measures to a page
 * Note: puppeteer-real-browser handles most stealth automatically
 * @param {Page} page - Puppeteer page object
 * @param {string} userAgent - Optional custom user agent
 */
export async function applyStealthToPage(page, userAgent = null) {
  // puppeteer-real-browser handles stealth automatically
  // Only apply custom user agent if specified
  if (userAgent) {
    await page.setUserAgent(userAgent);
  }

  // Inject weak signals mitigation script for this page
  try {
    const mitigationScriptPath = path.join(__dirname, '../scripts/weak-signals-mitigation.js');
    const mitigationScript = await fs.readFile(mitigationScriptPath, 'utf8');
    await page.evaluateOnNewDocument(mitigationScript);
  } catch (error) {
    console.warn('Failed to inject weak signals mitigation script on new page:', error.message);
  }

  // Force all links to open in current tab (override target="_blank")
  await page.evaluateOnNewDocument(() => {
    // Remove target="_blank" from all links
    const removeTargetBlank = () => {
      const links = document.querySelectorAll('a[target="_blank"], a[target="blank"]');
      links.forEach(link => {
        link.removeAttribute('target');
      });
    };

    // Run on DOM ready
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', removeTargetBlank);
    } else {
      removeTargetBlank();
    }

    // Also observe for dynamically added links
    const observer = new MutationObserver(() => {
      removeTargetBlank();
    });

    // Start observing when DOM is ready
    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true
      });
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        observer.observe(document.body, {
          childList: true,
          subtree: true
        });
      });
    }

    // Override window.open to navigate in current tab instead
    const originalWindowOpen = window.open;
    window.open = function(url, target, features) {
      // If trying to open in new window/tab, navigate current page instead
      if (url) {
        window.location.href = url;
        return window;
      }
      // If no URL, use original behavior
      return originalWindowOpen.call(this, url, target, features);
    };
  });

  // Also block popup windows at the Puppeteer level
  page.on('popup', async (popup) => {
    const popupUrl = popup.url();
    console.log(`[Browser] Blocked popup to ${popupUrl}, navigating current tab instead`);

    // Navigate the current page to the popup URL
    if (popupUrl && popupUrl !== 'about:blank') {
      await page.goto(popupUrl).catch(err => {
        console.error('[Browser] Failed to navigate to popup URL:', err.message);
      });
    }

    // Close the popup
    await popup.close().catch(() => {});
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
 * @param {string} config.sessionName - Use existing session profile
 * @param {string} config.forkFrom - Fork from existing session (creates copy)
 * @returns {Promise<Object>} Browser information
 */
export async function createBrowser(browserId, config = {}) {
  if (browsers.has(browserId)) {
    throw new Error(`Browser '${browserId}' already exists`);
  }

  // Merge config with defaults
  const browserConfig = { ...defaultBrowserConfig, ...config };

  // Set up user data directory based on session configuration
  let userDataDir;
  let sessionInfo = null;

  if (config.sessionName && config.forkFrom) {
    throw new Error('Cannot specify both sessionName and forkFrom. Use sessionName to share a session, or forkFrom to copy it.');
  }

  if (config.sessionName) {
    // Use existing session profile directly (shared across browsers)
    const { getSessionPath, getSession } = await import('./sessionManager.mjs');

    try {
      sessionInfo = await getSession(config.sessionName);
      userDataDir = getSessionPath(config.sessionName);
      console.log(`Using session profile '${config.sessionName}' for browser '${browserId}'`);
    } catch (error) {
      throw new Error(`Session '${config.sessionName}' not found. Create it first or use forkFrom to copy from an existing session.`);
    }
  } else if (config.forkFrom) {
    // Fork from existing session (creates independent copy)
    const { getSessionPath, getSession } = await import('./sessionManager.mjs');
    const { execAsync } = await import('util');

    try {
      const sourceSession = await getSession(config.forkFrom);
      const sourceDir = getSessionPath(config.forkFrom);

      // Create unique user data dir for this browser by copying the session
      userDataDir = config.userDataDir || path.join('/home/user/.config/chromium', browserId);

      console.log(`Forking session '${config.forkFrom}' for browser '${browserId}'...`);

      // Copy session data to browser's user data directory
      const execPromise = promisify(exec);
      await execPromise(`cp -r "${sourceDir}" "${userDataDir}"`);

      sessionInfo = {
        forkedFrom: config.forkFrom,
        sourceSize: sourceSession.size
      };

      console.log(`✓ Browser '${browserId}' forked from session '${config.forkFrom}'`);
    } catch (error) {
      throw new Error(`Failed to fork from session '${config.forkFrom}': ${error.message}`);
    }
  } else if (config.sessionName === undefined && config.forkFrom === undefined) {
    // Check if there's a default session
    const { getDefaultSession, getSessionPath } = await import('./sessionManager.mjs');
    const defaultSession = await getDefaultSession();

    if (defaultSession) {
      // Use default session
      userDataDir = getSessionPath(defaultSession);
      sessionInfo = {
        usingDefault: defaultSession
      };
      console.log(`Using default session '${defaultSession}' for browser '${browserId}'`);
    } else {
      // No session specified and no default - create unique user data dir
      userDataDir = config.userDataDir || path.join('/home/user/.config/chromium', browserId);
    }
  } else {
    // Explicit userDataDir provided
    userDataDir = config.userDataDir || path.join('/home/user/.config/chromium', browserId);
  }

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
  // Note: When ignoreAllFlags=false, library adds --no-sandbox and --disable-dev-shm-usage automatically
  const displayNumber = vncInfo ? vncInfo.displayNumber : 99;
  const launchArgs = [
    `--display=:${displayNumber}`,
    '--no-default-browser-check',
    '--no-first-run',

    // Suppress Brave-specific messages and warnings
    '--disable-infobars',
    '--disable-brave-update',
    '--silent-launch',
    '--no-pings',
    '--disable-crash-reporter',
    '--disable-features=BraveRewards,BraveSync',
  ];

  // Window configuration
  if (browserConfig.enableVnc) {
    // For VNC-enabled browsers, always use 1920x1080 to match Xvfb display
    launchArgs.push('--window-size=1920,1080', '--window-position=0,0', '--start-maximized');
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
      path.join('/home/user/browser/extensions', ext)
    );
    launchArgs.push(`--load-extension=${extensionPaths.join(',')}`);
    // Allow our extensions to load (chrome-launcher adds --disable-extensions by default)
    launchArgs.push(`--disable-extensions-except=${extensionPaths.join(',')}`);
  }

  try {
    console.log(`🔧 Launching browser ${browserId} with puppeteer-real-browser...`);
    console.log(`🔧 Display number: ${displayNumber}, Launch args: ${launchArgs.join(' ')}`);

    // Launch browser with puppeteer-real-browser for bot-detection bypass
    const connectionResult = await connect({
      headless: browserConfig.headless || false,
      args: launchArgs,
      customConfig: {
        chromePath: '/usr/bin/brave-browser',
        userDataDir: userDataDir
      },
      turnstile: true,  // Enable turnstile solving capabilities
      connectOption: {
        defaultViewport: browserConfig.viewport,
        ignoreHTTPSErrors: true
      },
      disableXvfb: true,
      ignoreAllFlags: false  // Use library's default flags + our args for better compatibility
    });

    console.log(`✅ puppeteer-real-browser connect() returned:`, Object.keys(connectionResult));

    const { browser, page: initialPage } = connectionResult;

    // Apply custom user agent if specified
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

    // Inject weak signals mitigation script
    try {
      const mitigationScriptPath = path.join(__dirname, '../scripts/weak-signals-mitigation.js');
      const mitigationScript = await fs.readFile(mitigationScriptPath, 'utf8');
      await initialPage.evaluateOnNewDocument(mitigationScript);
      console.log('✓ Weak signals mitigation script injected');
    } catch (error) {
      console.warn('Failed to inject weak signals mitigation script:', error.message);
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

    // Sync all pages from the browser (in case session restored tabs)
    await syncBrowserTabs(browserId, browserInfo, initialPage);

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

    // Start active tab detection to track which tab is visible in VNC
    const { startActiveTabDetection } = await import('./multiBrowserTabManager.mjs');
    startActiveTabDetection(browserId);

    const result = {
      browserId,
      userDataDir,
      status: 'running',
      config: browserConfig,
      created: browserInfo.created
    };

    // Add session info if available
    if (sessionInfo) {
      result.session = sessionInfo;
    }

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
 * @param {boolean} keepUserData - Whether to preserve user data directory (default: true)
 * @returns {Promise<Object>} Deletion result
 */
export async function deleteBrowser(browserId, keepUserData = true) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  try {
    // Stop active tab detection
    const { stopActiveTabDetection } = await import('./multiBrowserTabManager.mjs');
    stopActiveTabDetection(browserId);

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
 * Update browser configuration and restart
 * @param {string} browserId - Browser identifier
 * @param {Object} newConfig - Updated browser configuration
 * @returns {Promise<Object>} Browser information
 */
export async function updateBrowser(browserId, newConfig) {
  const browserInfo = browsers.get(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const { userDataDir } = browserInfo;

  // Delete browser but keep user data
  await deleteBrowser(browserId, true);

  // Wait for VNC processes to fully terminate and ports to be released
  // This prevents race conditions with port conflicts
  await new Promise(resolve => setTimeout(resolve, 2000));

  // Recreate with updated config
  return await createBrowser(browserId, { ...newConfig, userDataDir });
}

/**
 * Clear browser data by deleting user data directory and restarting browser
 * @param {string} browserId - Browser identifier
 * @param {Object} _options - Unused, for backwards compatibility
 * @returns {Promise<Object>} Clear result
 */
export async function clearBrowserData(browserId, _options = {}) {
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
 * Sync all browser pages with internal tab tracking
 * This is needed when a browser restores tabs from a session
 * @param {string} browserId - Browser identifier
 * @param {Object} browserInfo - Browser information object
 * @param {Page} initialPage - The initial page returned by puppeteer
 */
async function syncBrowserTabs(browserId, browserInfo, initialPage) {
  try {
    console.log(`🔄 Syncing tabs for browser '${browserId}'...`);

    // Get all pages from the browser
    const allPages = await browserInfo.browser.pages();
    console.log(`Found ${allPages.length} pages in browser`);

    let tabIndex = 0;

    // Process each page
    for (const page of allPages) {
      // Check if this page is already tracked
      let isTracked = false;
      for (const tab of browserInfo.tabs.values()) {
        if (tab.page === page) {
          isTracked = true;
          break;
        }
      }

      // Skip if already tracked
      if (isTracked) {
        continue;
      }

      // Generate a unique tab ID for restored tabs
      const tabId = `restored_${Date.now()}_${tabIndex}`;

      // Apply stealth to restored page
      await applyStealthToPage(page, browserInfo.config.userAgent);

      // Get page info
      let url = 'about:blank';
      let title = 'New Tab';
      try {
        url = page.url();
        title = await page.title() || 'New Tab';
      } catch (error) {
        console.warn(`Could not get info for restored tab: ${error.message}`);
      }

      // Add to tabs map
      browserInfo.tabs.set(tabId, {
        tabId,
        page,
        url,
        title,
        index: tabIndex,
        active: page === initialPage,
        created: new Date(),
        restored: true // Mark as restored for tracking
      });

      console.log(`✓ Synced restored tab: ${tabId} (${title})`);
      tabIndex++;
    }

    console.log(`✓ Tab sync complete. Tracking ${browserInfo.tabs.size} tabs`);
  } catch (error) {
    console.error(`Failed to sync tabs for browser '${browserId}':`, error);
    // Don't throw - browser should still work with initial tab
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
  updateBrowser,
  clearBrowserData,
  getBrowserStatus,
  getAllBrowsers,
  clearAllBrowsers
};