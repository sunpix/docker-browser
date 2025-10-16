/**
 * POST /browsers/:browserId/scroll/to
 * Scroll to specific position
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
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
  }
};
