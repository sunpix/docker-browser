/**
 * POST /browsers/:browserId/type
 * Type text in the focused element
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { text, tabId, delay = 0 } = req.body;

      if (!text) {
        return res.status(400).json({
          success: false,
          error: 'Text is required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.keyboard.type(text, { delay });

      res.json({
        success: true,
        typed: text,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Type error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
