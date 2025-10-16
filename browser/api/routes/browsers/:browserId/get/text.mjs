/**
 * POST /browsers/:browserId/get/text
 * Get plain text content from the page
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      const text = await tab.page.evaluate(() => {
        return document.body.innerText || document.body.textContent || '';
      });

      res.json({
        success: true,
        text,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Get text error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
