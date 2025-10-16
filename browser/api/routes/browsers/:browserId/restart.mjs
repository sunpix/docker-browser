/**
 * POST /browsers/:browserId/restart
 * Restart a browser instance
 */

import * as browserManager from '../../../services/browserManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const result = await browserManager.restartBrowser(browserId);

      res.json({
        success: true,
        message: 'Browser restarted successfully',
        ...result
      });
    } catch (error) {
      console.error('Restart browser error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
