/**
 * POST /browsers/:browserId/click/viewport
 * Click at viewport coordinates
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { x, y, tabId, button = 'left', clickCount = 1 } = req.body;

      if (x === undefined || y === undefined) {
        return res.status(400).json({
          success: false,
          error: 'Coordinates x and y are required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.mouse.click(x, y, { button, clickCount });

      res.json({
        success: true,
        clicked: true,
        coordinates: { x, y },
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Click viewport error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
