/**
 * POST /browsers/:browserId/clear
 * Clear browser data (cookies, cache, etc.)
 */

import * as browserManager from '../../../services/browserManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const options = req.body;

      const result = await browserManager.clearBrowserData(browserId, options);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Clear browser data error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
