/**
 * Browser Navigation Routes
 * Handles navigation, scrolling, and history for browser instances
 */

import { Router } from 'express';
import * as tabManager from '../services/multiBrowserTabManager.mjs';

const router = Router({ mergeParams: true });

/**
 * POST /browsers/:browserId/navigate
 * Navigate to a URL in the browser
 */
router.post('/navigate', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { url, tabId, waitUntil = 'networkidle2' } = req.body;
    
    if (!url) {
      return res.status(400).json({
        success: false,
        error: 'URL is required'
      });
    }

    // Validate URL format
    try {
      // Try to parse the URL to check if it's valid
      const parsedUrl = new URL(url);
      // Check if protocol is valid
      if (!['http:', 'https:', 'file:', 'about:', 'chrome:'].includes(parsedUrl.protocol)) {
        return res.status(400).json({
          success: false,
          error: `Invalid URL protocol: ${parsedUrl.protocol}`
        });
      }
    } catch (urlError) {
      // If URL parsing fails, it's an invalid URL
      return res.status(400).json({
        success: false,
        error: `Invalid URL format: ${url}`
      });
    }

    // Get the tab (specific or active)
    const tab = tabManager.getTab(browserId, tabId);
    
    // Navigate
    await tab.page.goto(url, { 
      waitUntil,
      timeout: 30000 
    });

    // Update tab info
    const currentUrl = tab.page.url();
    const title = await tab.page.title();
    tabManager.updateTabInfo(browserId, tab.tabId, currentUrl, title);
    
    res.json({
      success: true,
      url: currentUrl,
      title,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Navigate error:', error);
    
    // Handle specific navigation errors
    if (error.message.includes('net::ERR_NAME_NOT_RESOLVED') || 
        error.message.includes('net::ERR_CONNECTION_REFUSED') ||
        error.message.includes('net::ERR_INVALID_URL')) {
      return res.status(400).json({
        success: false,
        error: `Failed to navigate to URL: ${error.message}`
      });
    }
    
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/back
 * Go back in browser history
 */
router.post('/back', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.goBack({ waitUntil: 'networkidle2' });
    
    const currentUrl = tab.page.url();
    const title = await tab.page.title();
    tabManager.updateTabInfo(browserId, tab.tabId, currentUrl, title);
    
    res.json({
      success: true,
      url: currentUrl,
      title,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Go back error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/forward
 * Go forward in browser history
 */
router.post('/forward', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.goForward({ waitUntil: 'networkidle2' });
    
    const currentUrl = tab.page.url();
    const title = await tab.page.title();
    tabManager.updateTabInfo(browserId, tab.tabId, currentUrl, title);
    
    res.json({
      success: true,
      url: currentUrl,
      title,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Go forward error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/reload
 * Reload the current page
 */
router.post('/reload', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId, waitUntil = 'networkidle2' } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.reload({ waitUntil });
    
    const currentUrl = tab.page.url();
    const title = await tab.page.title();
    tabManager.updateTabInfo(browserId, tab.tabId, currentUrl, title);
    
    res.json({
      success: true,
      url: currentUrl,
      title,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Reload error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/scroll/down
 * Scroll down on the page
 */
router.post('/scroll/down', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { pixels = 500, tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const scrollPosition = await tab.page.evaluate((px) => {
      window.scrollBy(0, px);
      return {
        x: window.scrollX,
        y: window.scrollY,
        maxY: document.documentElement.scrollHeight - window.innerHeight
      };
    }, pixels);
    
    res.json({
      success: true,
      scrollPosition,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Scroll down error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/scroll/up
 * Scroll up on the page
 */
router.post('/scroll/up', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { pixels = 500, tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const scrollPosition = await tab.page.evaluate((px) => {
      window.scrollBy(0, -px);
      return {
        x: window.scrollX,
        y: window.scrollY,
        maxY: document.documentElement.scrollHeight - window.innerHeight
      };
    }, pixels);
    
    res.json({
      success: true,
      scrollPosition,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Scroll up error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/scroll/to
 * Scroll to specific position
 */
router.post('/scroll/to', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { x = 0, y = 0, tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const scrollPosition = await tab.page.evaluate((scrollX, scrollY) => {
      window.scrollTo(scrollX, scrollY);
      return {
        x: window.scrollX,
        y: window.scrollY,
        maxY: document.documentElement.scrollHeight - window.innerHeight
      };
    }, x, y);
    
    res.json({
      success: true,
      scrollPosition,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Scroll to error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/search
 * Perform a web search
 */
router.post('/search', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { query, engine = 'google', tabId } = req.body;
    
    if (!query) {
      return res.status(400).json({
        success: false,
        error: 'Search query is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    // Search engine URLs
    const searchEngines = {
      google: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
      bing: `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
      duckduckgo: `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
      yahoo: `https://search.yahoo.com/search?p=${encodeURIComponent(query)}`,
      brave: `https://search.brave.com/search?q=${encodeURIComponent(query)}`
    };

    const searchUrl = searchEngines[engine.toLowerCase()];
    if (!searchUrl) {
      return res.status(400).json({
        success: false,
        error: `Unknown search engine: ${engine}`
      });
    }

    await tab.page.goto(searchUrl, { waitUntil: 'networkidle2' });
    
    const currentUrl = tab.page.url();
    const title = await tab.page.title();
    tabManager.updateTabInfo(browserId, tab.tabId, currentUrl, title);
    
    res.json({
      success: true,
      url: currentUrl,
      title,
      engine,
      query,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Search error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /browsers/:browserId/search/engines
 * Get available search engines
 */
router.get('/search/engines', async (req, res) => {
  res.json({
    success: true,
    engines: ['google', 'bing', 'duckduckgo', 'yahoo', 'brave']
  });
});

export default router;