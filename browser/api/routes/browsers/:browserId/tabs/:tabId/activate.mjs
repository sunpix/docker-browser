/**
 * POST /browsers/:browserId/tabs/:tabId/activate
 * Switch to a specific tab (make it active)
 */

import * as tabManager from '../../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId, tabId } = req.params;
      const result = tabManager.switchToTab(browserId, tabId);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Activate tab error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
