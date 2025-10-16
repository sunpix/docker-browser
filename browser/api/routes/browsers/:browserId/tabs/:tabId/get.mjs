/**
 * GET /browsers/:browserId/tabs/:tabId
 * Get tab details
 */

import * as tabManager from '../../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const { browserId, tabId } = req.params;
      const tabDetails = await tabManager.getTabDetails(browserId, tabId);

      if (!tabDetails) {
        return res.status(404).json({
          success: false,
          error: `Tab '${tabId}' not found in browser '${browserId}'`
        });
      }

      res.json({
        success: true,
        ...tabDetails
      });
    } catch (error) {
      console.error('Get tab details error:', error);
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
};
