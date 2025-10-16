/**
 * POST /browsers/:browserId/get/html
 * Get HTML content from the page
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { selector, tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      let html;
      if (selector) {
        // Get HTML of specific element
        html = await tab.page.$eval(selector, el => el.outerHTML);
      } else {
        // Get full page HTML
        html = await tab.page.content();
      }

      res.json({
        success: true,
        html,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Get HTML error:', error);

      if (error.message.includes('failed to find element')) {
        return res.status(404).json({
          success: false,
          error: `Element not found: ${req.body.selector}`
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
