/**
 * DELETE /browsers/:browserId
 * Delete a browser instance
 */

import * as browserManager from '../../../services/browserManager.mjs';

export default {
  method: 'delete',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { keepUserData = false } = req.body;

      const result = await browserManager.deleteBrowser(browserId, keepUserData);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Delete browser error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
