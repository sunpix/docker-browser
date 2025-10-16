/**
 * POST /browsers/:browserId/mouse/move
 * Move mouse to coordinates
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { x, y, tabId } = req.body;

      if (x === undefined || y === undefined) {
        return res.status(400).json({
          success: false,
          error: 'Coordinates x and y are required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.mouse.move(x, y);

      res.json({
        success: true,
        position: { x, y },
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Mouse move error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
