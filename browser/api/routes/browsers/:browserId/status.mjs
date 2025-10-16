/**
 * GET /browsers/:browserId/status
 * Get browser health and status
 */

import * as browserManager from '../../../services/browserManager.mjs';

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const status = await browserManager.getBrowserStatus(browserId);

      if (!status) {
        return res.status(404).json({
          success: false,
          error: `Browser '${browserId}' not found`
        });
      }

      res.json({
        success: true,
        ...status
      });
    } catch (error) {
      console.error('Get browser status error:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
};
