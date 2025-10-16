/**
 * POST /browsers/:browserId/click/element
 * Click on a DOM element by selector
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { selector, tabId, button = 'left', clickCount = 1 } = req.body;

      if (!selector) {
        return res.status(400).json({
          success: false,
          error: 'Element selector is required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      // Wait for element and click
      await tab.page.waitForSelector(selector, { timeout: 5000 });
      await tab.page.click(selector, { button, clickCount });

      res.json({
        success: true,
        clicked: true,
        selector,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Click element error:', error);

      if (error.message.includes('waiting for selector')) {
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
