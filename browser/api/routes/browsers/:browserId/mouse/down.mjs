/**
 * POST /browsers/:browserId/mouse/down
 * Press mouse button down
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { button = 'left', tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.mouse.down({ button });

      res.json({
        success: true,
        button,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Mouse down error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
