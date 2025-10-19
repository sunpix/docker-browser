/**
 * Multi-Browser Tab Manager Service
 * Manages tabs within browser instances
 */

import { getBrowser, applyStealthToPage } from './browserManager.mjs';

// Track active tab detection intervals for each browser
const activeTabDetectors = new Map();

/**
 * Create a new tab in a browser
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - User-defined tab ID (optional)
 * @param {string} url - Initial URL (optional)
 * @returns {Promise<Object>} Tab information
 */
export async function createTab(browserId, tabId = null, url = null) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  // Generate tab ID if not provided
  if (!tabId) {
    tabId = `tab_${Date.now()}`;
  }

  // Check if tab ID already exists
  if (browserInfo.tabs.has(tabId)) {
    throw new Error(`Tab '${tabId}' already exists in browser '${browserId}'`);
  }

  try {
    // Create new page
    const page = await browserInfo.browser.newPage();

    // Apply stealth measures to new tab
    await applyStealthToPage(page, browserInfo.config.userAgent);

    // Navigate to URL if provided
    if (url) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }

    // Set all other tabs as inactive
    for (const tab of browserInfo.tabs.values()) {
      tab.active = false;
    }

    // Create tab entry
    const tabInfo = {
      tabId,
      browserId,
      page,
      url: url || 'about:blank',
      title: await page.title() || 'New Tab',
      index: browserInfo.tabs.size,
      active: true,
      created: new Date(),
      overlayEnabled: false
    };

    // Store tab
    browserInfo.tabs.set(tabId, tabInfo);

    // Setup overlay persistence listener
    setupOverlayPersistence(tabInfo);

    return {
      tabId,
      browserId,
      url: tabInfo.url,
      title: tabInfo.title,
      index: tabInfo.index,
      created: tabInfo.created
    };
  } catch (error) {
    console.error(`Failed to create tab in browser '${browserId}':`, error);
    throw error;
  }
}

/**
 * List all tabs in a browser
 * @param {string} browserId - Browser identifier
 * @returns {Array} List of tabs
 */
export async function listTabs(browserId) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const tabs = [];
  for (const tab of browserInfo.tabs.values()) {
    try {
      // Update tab info with current page state
      tab.url = tab.page.url();
      tab.title = await tab.page.title();
    } catch (error) {
      // Page might be closed or crashed
      console.error(`Error updating tab '${tab.tabId}':`, error);
    }

    tabs.push({
      tabId: tab.tabId,
      url: tab.url,
      title: tab.title,
      index: tab.index,
      active: tab.active
    });
  }

  return tabs;
}

/**
 * Get tab details
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier
 * @returns {Promise<Object>} Tab details
 */
export async function getTabDetails(browserId, tabId) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const tab = browserInfo.tabs.get(tabId);
  if (!tab) {
    return null;
  }

  try {
    // Update with current page state
    tab.url = tab.page.url();
    tab.title = await tab.page.title();

    return {
      tabId: tab.tabId,
      browserId: tab.browserId,
      url: tab.url,
      title: tab.title,
      index: tab.index,
      active: tab.active,
      created: tab.created
    };
  } catch (error) {
    console.error(`Error getting tab details for '${tabId}':`, error);
    throw error;
  }
}

/**
 * Detect which tab is currently active/visible in the browser
 * This runs periodically to sync with user interactions in VNC
 * @param {string} browserId - Browser identifier
 */
async function detectActiveTab(browserId) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo || !browserInfo.browser) {
    return;
  }

  try {
    // Get all targets (pages)
    const targets = await browserInfo.browser.targets();

    // Find the active page (the one that's currently visible)
    for (const target of targets) {
      if (target.type() === 'page') {
        const page = await target.page();
        if (page) {
          // Check if this page is in foreground by checking if it's the active target
          const isActive = target === browserInfo.browser.target();

          // Find which tab this page belongs to
          for (const [tabId, tabInfo] of browserInfo.tabs.entries()) {
            if (tabInfo.page === page) {
              const wasActive = tabInfo.active;

              // Update active state based on what we detected
              // A page is active if it's the most recently interacted with
              try {
                // Use page.target() to check if it's the currently focused target
                const pages = await browserInfo.browser.pages();
                const activePageIndex = pages.indexOf(page);
                const isCurrentlyActive = activePageIndex === pages.length - 1 || await page.evaluate(() => document.hasFocus());

                if (isCurrentlyActive && !wasActive) {
                  console.log(`[Tab Tracker] Tab '${tabId}' became active in browser '${browserId}'`);
                  // Set all tabs as inactive
                  for (const t of browserInfo.tabs.values()) {
                    t.active = false;
                  }
                  // Set this tab as active
                  tabInfo.active = true;
                }
              } catch (err) {
                // Page might be closed or not ready
              }
              break;
            }
          }
        }
      }
    }
  } catch (error) {
    // Browser might be closed or in bad state
    if (error.message.includes('closed') || error.message.includes('disconnected')) {
      stopActiveTabDetection(browserId);
    }
  }
}

/**
 * Start active tab detection for a browser
 * @param {string} browserId - Browser identifier
 */
export function startActiveTabDetection(browserId) {
  // Stop existing detector if any
  stopActiveTabDetection(browserId);

  // Start polling every 2 seconds
  const interval = setInterval(() => {
    detectActiveTab(browserId);
  }, 2000);

  activeTabDetectors.set(browserId, interval);
  console.log(`[Tab Tracker] Started active tab detection for browser '${browserId}'`);
}

/**
 * Stop active tab detection for a browser
 * @param {string} browserId - Browser identifier
 */
export function stopActiveTabDetection(browserId) {
  const interval = activeTabDetectors.get(browserId);
  if (interval) {
    clearInterval(interval);
    activeTabDetectors.delete(browserId);
    console.log(`[Tab Tracker] Stopped active tab detection for browser '${browserId}'`);
  }
}

/**
 * Get tab or active tab
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier (optional)
 * @returns {Object} Tab info
 */
export function getTab(browserId, tabId = null) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  if (tabId) {
    const tab = browserInfo.tabs.get(tabId);
    if (!tab) {
      throw new Error(`Tab '${tabId}' not found in browser '${browserId}'`);
    }

    // When explicitly accessing a tab, make it active and bring to front
    if (!tab.active) {
      for (const t of browserInfo.tabs.values()) {
        t.active = false;
      }
      tab.active = true;
      console.log(`[Tab Manager] Switching to tab '${tabId}' in browser '${browserId}'`);

      // Bring page to front
      tab.page.bringToFront().catch(err =>
        console.error(`Failed to bring tab to front:`, err)
      );
    }

    return tab;
  }

  // Get active tab
  for (const tab of browserInfo.tabs.values()) {
    if (tab.active) {
      return tab;
    }
  }

  // If no active tab, get first tab
  const firstTab = browserInfo.tabs.values().next().value;
  if (firstTab) {
    firstTab.active = true;
    return firstTab;
  }

  throw new Error(`No tabs found in browser '${browserId}'`);
}

/**
 * Close a tab
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier
 * @returns {Promise<Object>} Close result
 */
export async function closeTab(browserId, tabId) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const tab = browserInfo.tabs.get(tabId);
  if (!tab) {
    throw new Error(`Tab '${tabId}' not found in browser '${browserId}'`);
  }

  try {
    // Close the page
    await tab.page.close();
    
    // Remove from tabs
    browserInfo.tabs.delete(tabId);

    // If this was the active tab, activate another one
    if (tab.active && browserInfo.tabs.size > 0) {
      const nextTab = browserInfo.tabs.values().next().value;
      if (nextTab) {
        nextTab.active = true;
      }
    }

    // Re-index remaining tabs
    let index = 0;
    for (const remainingTab of browserInfo.tabs.values()) {
      remainingTab.index = index++;
    }

    return {
      message: `Tab '${tabId}' closed`
    };
  } catch (error) {
    console.error(`Failed to close tab '${tabId}':`, error);
    throw error;
  }
}

/**
 * Close all tabs in a browser (except one)
 * @param {string} browserId - Browser identifier
 * @returns {Promise<Object>} Close result
 */
export async function closeAllTabs(browserId) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  let closedCount = 0;
  const tabIds = Array.from(browserInfo.tabs.keys());

  // Keep the first tab open (browser needs at least one tab)
  for (let i = 1; i < tabIds.length; i++) {
    try {
      await closeTab(browserId, tabIds[i]);
      closedCount++;
    } catch (error) {
      console.error(`Failed to close tab '${tabIds[i]}':`, error);
    }
  }

  // Navigate the remaining tab to blank page
  if (tabIds.length > 0) {
    const remainingTab = browserInfo.tabs.get(tabIds[0]);
    if (remainingTab) {
      try {
        await remainingTab.page.goto('about:blank');
        remainingTab.url = 'about:blank';
        remainingTab.title = 'New Tab';
      } catch (error) {
        console.error('Failed to reset remaining tab:', error);
      }
    }
  }

  return {
    message: 'All tabs closed',
    count: closedCount
  };
}

/**
 * Switch to a tab (make it active)
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier
 * @returns {Object} Switch result
 */
export function switchToTab(browserId, tabId) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    throw new Error(`Browser '${browserId}' not found`);
  }

  const targetTab = browserInfo.tabs.get(tabId);
  if (!targetTab) {
    throw new Error(`Tab '${tabId}' not found in browser '${browserId}'`);
  }

  // Set all tabs as inactive
  for (const tab of browserInfo.tabs.values()) {
    tab.active = false;
  }

  // Set target tab as active
  targetTab.active = true;

  // Bring page to front
  targetTab.page.bringToFront().catch(err => 
    console.error(`Failed to bring tab to front:`, err)
  );

  return {
    message: `Switched to tab '${tabId}'`,
    tabId
  };
}

/**
 * Update tab URL
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier
 * @param {string} url - New URL
 * @param {string} title - New title
 */
export function updateTabInfo(browserId, tabId, url, title) {
  const browserInfo = getBrowser(browserId);
  if (!browserInfo) {
    return;
  }

  const tab = browserInfo.tabs.get(tabId);
  if (tab) {
    if (url !== undefined) tab.url = url;
    if (title !== undefined) tab.title = title;
  }
}

/**
 * Inject overlay script into a page
 * @param {Object} page - Puppeteer page
 * @returns {Promise<Object>} Overlay result
 */
async function injectOverlay(page) {
  return await page.evaluate(() => {
    // Check if overlays already exist
    const existingOverlays = document.querySelectorAll('.browser-api-overlay');
    if (existingOverlays.length > 0) {
      return { injected: false, reason: 'already exists' };
    }

    // Create new overlays
    const clickable = document.querySelectorAll('a, button, input, select, textarea, [onclick], [role="button"]');
    const overlayElements = [];
    let labelCounter = 1;

    clickable.forEach((el) => {
      const rect = el.getBoundingClientRect();
      // Check if element has dimensions (is actually rendered), but include ALL elements on page
      if (rect.width > 0 && rect.height > 0) {
        const label = labelCounter.toString();
        labelCounter++;

        // Create overlay element
        const overlay = document.createElement('div');
        overlay.className = 'browser-api-overlay';
        overlay.setAttribute('data-overlay-label', label);
        overlay.setAttribute('data-element-type', el.tagName.toLowerCase());

        // Store reference to track element for re-positioning on scroll
        overlay._trackedElement = el;

        // Use absolute positioning to support full page, not just viewport
        const isVisible = rect.top >= 0 && rect.left >= 0 &&
                         rect.top < window.innerHeight && rect.left < window.innerWidth;

        overlay.style.cssText = `
          position: absolute;
          left: ${rect.left + window.scrollX}px;
          top: ${rect.top + window.scrollY}px;
          width: ${rect.width}px;
          height: ${rect.height}px;
          border: 2px solid rgba(255, 0, 0, 0.8);
          box-sizing: border-box;
          z-index: 2147483647;
          pointer-events: none;
          transition: all 0.1s ease-out;
          display: ${isVisible ? 'block' : 'none'};
        `;

        // Create label badge
        const badge = document.createElement('div');
        badge.style.cssText = `
          position: absolute;
          top: -2px;
          left: -2px;
          background: rgba(255, 0, 0, 0.9);
          color: white;
          font-weight: bold;
          font-size: 11px;
          font-family: monospace;
          padding: 2px 6px;
          border-radius: 3px;
          line-height: 1;
          white-space: nowrap;
        `;
        badge.textContent = label;
        overlay.appendChild(badge);

        document.body.appendChild(overlay);

        overlayElements.push({
          label,
          text: el.textContent?.trim().substring(0, 100) || '',
          selector: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : el.className ? `.${el.className.split(' ')[0]}` : ''),
          type: el.tagName.toLowerCase(),
          href: el.href || null
        });
      }
    });

    // Add scroll listener to update overlay visibility (show/hide based on viewport)
    if (!window._overlayScrollListener) {
      window._overlayScrollListener = () => {
        const overlays = document.querySelectorAll('.browser-api-overlay');
        overlays.forEach(overlay => {
          const el = overlay._trackedElement;
          if (el) {
            const rect = el.getBoundingClientRect();
            // Update position and visibility
            if (rect.width > 0 && rect.height > 0) {
              // Update absolute position
              overlay.style.left = (rect.left + window.scrollX) + 'px';
              overlay.style.top = (rect.top + window.scrollY) + 'px';
              overlay.style.width = rect.width + 'px';
              overlay.style.height = rect.height + 'px';

              // Show if in viewport, hide if not
              const isVisible = rect.top >= -rect.height && rect.left >= -rect.width &&
                               rect.top < window.innerHeight + rect.height &&
                               rect.left < window.innerWidth + rect.width;
              overlay.style.display = isVisible ? 'block' : 'none';
            } else {
              overlay.style.display = 'none';
            }
          }
        });
      };

      window.addEventListener('scroll', window._overlayScrollListener, { passive: true });
      window.addEventListener('resize', window._overlayScrollListener, { passive: true });
    }

    return { injected: true, count: overlayElements.length, elements: overlayElements };
  });
}

/**
 * Remove overlay from a page
 * @param {Object} page - Puppeteer page
 */
async function removeOverlay(page) {
  await page.evaluate(() => {
    const existingOverlays = document.querySelectorAll('.browser-api-overlay');
    existingOverlays.forEach(el => el.remove());

    // Clean up listeners
    if (window._overlayScrollListener) {
      window.removeEventListener('scroll', window._overlayScrollListener);
      window.removeEventListener('resize', window._overlayScrollListener);
      delete window._overlayScrollListener;
    }
  });
}

/**
 * Setup overlay persistence for a tab
 * @param {Object} tabInfo - Tab information
 */
export function setupOverlayPersistence(tabInfo) {
  const { page, tabId, browserId } = tabInfo;

  // Check if listener already exists
  if (tabInfo._overlayListenerAttached) {
    console.log(`[Overlay] Listener already attached for tab '${tabId}', skipping`);
    return;
  }

  // Listen for frame navigation (most reliable for detecting page changes)
  page.on('framenavigated', async (frame) => {
    // Only handle main frame navigation (not iframes)
    if (frame !== page.mainFrame()) {
      return;
    }

    console.log(`[Overlay] Page navigation detected for tab '${tabId}' to URL: ${frame.url()}, overlayEnabled: ${tabInfo.overlayEnabled}`);

    if (tabInfo.overlayEnabled) {
      console.log(`[Overlay] Re-injecting overlay for tab '${tabId}' in browser '${browserId}'`);
      try {
        // Wait for DOM to be ready
        await page.waitForSelector('body', { timeout: 5000 }).catch(() => {
          console.log(`[Overlay] Body not ready yet for tab '${tabId}', will try anyway`);
        });

        // Add a small delay to ensure DOM is stable
        await new Promise(resolve => setTimeout(resolve, 200));

        const result = await injectOverlay(page);
        console.log(`[Overlay] Re-injection result for tab '${tabId}':`, result);
      } catch (error) {
        console.error(`[Overlay] Failed to re-inject overlay for tab '${tabId}':`, error.message);
      }
    } else {
      console.log(`[Overlay] Overlay is disabled for tab '${tabId}', not re-injecting`);
    }
  });

  tabInfo._overlayListenerAttached = true;
  console.log(`[Overlay] Setup framenavigated listener for tab '${tabId}' in browser '${browserId}'`);
}

/**
 * Enable overlay for a tab
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier (optional, uses active tab if not provided)
 * @returns {Promise<Object>} Overlay result
 */
export async function enableOverlay(browserId, tabId) {
  const tab = getTab(browserId, tabId);

  console.log(`[Overlay] Enabling overlay for tab '${tab.tabId}' in browser '${browserId}'`);

  // Ensure persistence listener is attached (important for existing tabs)
  setupOverlayPersistence(tab);

  const result = await injectOverlay(tab.page);

  if (result.injected) {
    tab.overlayEnabled = true;
    console.log(`[Overlay] Successfully enabled overlay for tab '${tab.tabId}' in browser '${browserId}', overlayEnabled is now: ${tab.overlayEnabled}`);
  } else {
    console.log(`[Overlay] Overlay not injected for tab '${tab.tabId}': ${result.reason || 'unknown reason'}`);
  }

  return result;
}

/**
 * Disable overlay for a tab
 * @param {string} browserId - Browser identifier
 * @param {string} tabId - Tab identifier (optional, uses active tab if not provided)
 */
export async function disableOverlay(browserId, tabId) {
  const tab = getTab(browserId, tabId);

  await removeOverlay(tab.page);
  tab.overlayEnabled = false;

  console.log(`[Overlay] Disabled overlay for tab '${tab.tabId}' in browser '${browserId}', overlayEnabled is now: ${tab.overlayEnabled}`);
}

/**
 * Attach overlay persistence to all existing tabs across all browsers
 * Useful for reconnecting after server restart
 */
export async function attachOverlayPersistenceToExistingTabs() {
  const { listBrowsers } = await import('./browserManager.mjs');
  const browsers = await listBrowsers();

  let totalTabs = 0;
  for (const browserInfo of browsers) {
    const browserData = getBrowser(browserInfo.browserId);
    if (browserData && browserData.tabs) {
      for (const tab of browserData.tabs.values()) {
        setupOverlayPersistence(tab);
        totalTabs++;
      }
    }
  }

  console.log(`[Overlay] Attached persistence listeners to ${totalTabs} existing tabs`);
}

export default {
  createTab,
  listTabs,
  getTabDetails,
  getTab,
  closeTab,
  closeAllTabs,
  switchToTab,
  updateTabInfo,
  startActiveTabDetection,
  stopActiveTabDetection,
  setupOverlayPersistence,
  attachOverlayPersistenceToExistingTabs,
  enableOverlay,
  disableOverlay
};