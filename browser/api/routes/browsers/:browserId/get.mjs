/**
 * GET /browsers/:browserId
 * Get detailed browser information
 */

import * as browserManager from '../../../services/browserManager.mjs';

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const browserDetails = await browserManager.getBrowserDetails(browserId);

      if (!browserDetails) {
        return res.status(404).json({
          success: false,
          error: `Browser '${browserId}' not found`
        });
      }

      res.json({
        success: true,
        ...browserDetails
      });
    } catch (error) {
      console.error('Get browser details error:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
};
