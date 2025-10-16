/**
 * POST /browsers/:browserId/tabs
 * Create a new tab in the browser
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId, url } = req.body;

      const result = await tabManager.createTab(browserId, tabId, url);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Create tab error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 400;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
