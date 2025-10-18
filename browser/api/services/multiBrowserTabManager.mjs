/**
 * Multi-Browser Tab Manager Service
 * Manages tabs within browser instances
 */

import { getBrowser, applyStealthToPage } from './browserManager.mjs';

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
      created: new Date()
    };

    // Store tab
    browserInfo.tabs.set(tabId, tabInfo);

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

    // Mark this tab as active when it's accessed
    if (!tab.active) {
      for (const t of browserInfo.tabs.values()) {
        t.active = false;
      }
      tab.active = true;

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

export default {
  createTab,
  listTabs,
  getTabDetails,
  getTab,
  closeTab,
  closeAllTabs,
  switchToTab,
  updateTabInfo
};