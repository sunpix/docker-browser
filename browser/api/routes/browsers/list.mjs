/**
 * GET /browsers
 * List all active browsers
 */

import * as browserManager from '../../services/browserManager.mjs';

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const browsers = await browserManager.listBrowsers();

      res.json({
        success: true,
        browsers,
        total: browsers.length
      });
    } catch (error) {
      console.error('List browsers error:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
};
