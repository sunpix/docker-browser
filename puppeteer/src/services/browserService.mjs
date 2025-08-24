/**
 * Browser Service
 * Handles browser instance management and operations
 */

import { connect } from "puppeteer-real-browser";
import { BROWSER_CONFIG } from '../config/browser.mjs';
import { addTab, clearAllTabs } from './tabService.mjs';

// Browser instance
let browser = null;

/**
 * Get current browser instance
 */
export const getBrowser = () => browser;

/**
 * Check if browser is running and healthy
 */
export const isBrowserHealthy = async () => {
  if (!browser) return false;
  
  try {
    // Try to get pages - if this fails, browser is dead
    await browser.pages();
    return true;
  } catch (error) {
    console.log('Browser health check failed:', error.message);
    return false;
  }
};

/**
 * Ensure browser is running, restart if needed
 */
export const ensureBrowserRunning = async () => {
  const isHealthy = await isBrowserHealthy();
  if (!isHealthy) {
    console.log('Browser not healthy, restarting...');
    try {
      await restartBrowser();
    } catch (error) {
      console.error('Failed to restart browser:', error);
      // Try to initialize fresh if restart failed
      try {
        await initializeBrowser();
      } catch (initError) {
        console.error('Failed to initialize browser:', initError);
        throw new Error('Browser failed to start');
      }
    }
  }
  return browser;
};

/**
 * Setup browser event listeners for tab detection
 */
const setupBrowserEventListeners = async (browser) => {
  const { generateTabId, addTab, removeTab, getAllTabs } = await import('./tabService.mjs');
  
  // Listen for new targets (tabs/pages) being created
  browser.on('targetcreated', async (target) => {
    if (target.type() === 'page') {
      try {
        const page = await target.page();
        if (page) {
          const url = await page.url();
          
          // Check if this page is already tracked
          const trackedPages = Array.from(getAllTabs().values()).map(tab => tab.page);
          const isTracked = trackedPages.some(trackedPage => trackedPage === page);
          
          if (!isTracked && url !== 'about:blank') {
            const newTabId = generateTabId();
            addTab(newTabId, page);
            console.log(`🆕 Detected new tab created manually: ${newTabId} (${url})`);
          }
        }
      } catch (error) {
        console.log('Error handling new target:', error.message);
      }
    }
  });
  
  // Listen for targets (tabs/pages) being destroyed
  browser.on('targetdestroyed', (target) => {
    if (target.type() === 'page') {
      // Find which tab was closed by checking our tracked tabs
      const tabs = getAllTabs();
      for (const [tabId, tab] of tabs.entries()) {
        try {
          if (tab.page && tab.page.target && tab.page.target() === target) {
            removeTab(tabId);
            console.log(`🗑️ Detected tab closed manually: ${tabId}`);
            break;
          }
        } catch (error) {
          // Page might already be closed, ignore errors
        }
      }
    }
  });
  
  console.log('Browser event listeners setup for tab detection');
};

/**
 * Initialize browser connection
 */
export const initializeBrowser = async () => {
  try {
    console.log("Starting browser instance...");
    
    const connection = await connect(BROWSER_CONFIG);
    browser = connection.browser;
    
    // Setup event listeners for tab detection
    await setupBrowserEventListeners(browser);
    
    // Create default tab from initial page
    const pages = await browser.pages();
    if (pages.length > 0) {
      addTab('default', pages[0]);
      console.log('Created default tab from initial page');
    }
    
    console.log("Browser started successfully");
    return browser;
  } catch (error) {
    console.error("Failed to start browser:", error);
    throw error;
  }
};

/**
 * Restart browser instance
 */
export const restartBrowser = async () => {
  try {
    console.log('Restarting browser...');
    
    // Clear all tabs
    await clearAllTabs();
    
    // Close browser if exists
    if (browser) {
      await browser.close();
    }
    
    // Start fresh browser
    await initializeBrowser();
    
    console.log('Browser restarted successfully');
    return browser;
  } catch (error) {
    console.error('Failed to restart browser:', error);
    throw error;
  }
};

/**
 * Create a new page/tab
 */
export const createNewPage = async () => {
  // Ensure browser is running before creating page
  await ensureBrowserRunning();
  
  if (!browser) {
    throw new Error('Browser failed to start');
  }
  
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    return page;
  } catch (error) {
    console.error('Failed to create new page:', error);
    // If page creation failed, try to restart browser and try once more
    await restartBrowser();
    const page = await browser.newPage();
    await page.goto('about:blank');
    return page;
  }
};

/**
 * Get all browser pages
 */
export const getAllPages = async () => {
  if (!browser) {
    return [];
  }
  
  try {
    const pages = await browser.pages();
    const pageUrls = await Promise.all(
      pages.map(async (page) => {
        try {
          return await page.url();
        } catch (error) {
          return 'error getting url';
        }
      })
    );
    return pageUrls;
  } catch (error) {
    return ['error getting pages'];
  }
};

/**
 * Get browser debug information
 */
export const getBrowserDebugInfo = async () => {
  const allPages = await getAllPages();
  const tabsCount = (await import('./tabService.mjs')).getAllTabs().size;
  
  return {
    browserPages: allPages,
    untrackedPages: allPages.length - tabsCount
  };
};