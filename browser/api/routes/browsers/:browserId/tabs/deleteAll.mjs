/**
 * DELETE /browsers/:browserId/tabs
 * Close all tabs in the browser
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'delete',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const result = await tabManager.closeAllTabs(browserId);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Close all tabs error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
