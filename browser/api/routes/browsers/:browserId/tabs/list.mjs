/**
 * GET /browsers/:browserId/tabs
 * List all tabs in the browser
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const tabs = await tabManager.listTabs(browserId);

      res.json({
        success: true,
        tabs,
        total: tabs.length
      });
    } catch (error) {
      console.error('List tabs error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
