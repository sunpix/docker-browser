/**
 * POST /browsers/:browserId/navigate
 * Navigate to a URL in the browser
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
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
        const parsedUrl = new URL(url);
        if (!['http:', 'https:', 'file:', 'about:', 'chrome:', 'data:'].includes(parsedUrl.protocol)) {
          return res.status(400).json({
            success: false,
            error: `Invalid URL protocol: ${parsedUrl.protocol}`
          });
        }
      } catch (urlError) {
        return res.status(400).json({
          success: false,
          error: `Invalid URL format: ${url}`
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.goto(url, {
        waitUntil,
        timeout: 30000
      });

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
  }
};
