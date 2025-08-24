/**
 * Browser Routes & Controller
 * Handles browser-level operations like restart and cache clearing
 */

import { Router } from 'express';
import { restartBrowser, getBrowser } from '../services/browserService.mjs';
import { getTabStats, getAllTabs } from '../services/tabService.mjs';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';

const router = Router();

// Restart the browser - POST /browser/restart
router.post('/restart', asyncHandler(async (req, res) => {
  await restartBrowser();
  const stats = getTabStats();
  
  return successResponse(res, {
    message: 'Browser restarted successfully',
    activeTabs: stats.total
  });
}));

// Clear browser cache - POST /browser/clear-cache
router.post('/clear-cache', asyncHandler(async (req, res) => {
  const browser = getBrowser();
  
  if (!browser) {
    return errorResponse(res, 'Browser not initialized', 500);
  }
  
  try {
    // Get all tabs
    const tabs = getAllTabs();
    let clearedCount = 0;
    
    // Clear cache for each tab
    for (const [tabId, tab] of tabs) {
      try {
        const client = await tab.page.target().createCDPSession();
        
        // Clear cache, cookies, local storage, session storage, indexedDB
        await client.send('Network.clearBrowserCache');
        await client.send('Network.clearBrowserCookies');
        
        // Clear storage data (localStorage, sessionStorage, etc.)
        await tab.page.evaluate(() => {
          localStorage.clear();
          sessionStorage.clear();
        });
        
        clearedCount++;
      } catch (error) {
        console.log(`Failed to clear cache for tab ${tabId}:`, error.message);
      }
    }
    
    return successResponse(res, {
      message: 'Browser cache cleared successfully',
      tabsCleared: clearedCount,
      totalTabs: tabs.size
    });
  } catch (error) {
    console.error('Failed to clear browser cache:', error);
    return errorResponse(res, `Failed to clear cache: ${error.message}`, 500);
  }
}));

export default router;