/**
 * POST /browsers/:browserId/focus
 * Focus on an element
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { selector, tabId } = req.body;

      if (!selector) {
        return res.status(400).json({
          success: false,
          error: 'Selector is required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.focus(selector);

      res.json({
        success: true,
        focused: selector,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Focus error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
