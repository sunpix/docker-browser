/**
 * POST /browsers/:browserId/scroll/down
 * Scroll down on the page
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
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
  }
};
