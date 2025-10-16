/**
 * DELETE /browsers/:browserId/tabs/:tabId
 * Close a specific tab
 */

import * as tabManager from '../../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'delete',
  handler: async (req, res) => {
    try {
      const { browserId, tabId } = req.params;
      const result = await tabManager.closeTab(browserId, tabId);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Close tab error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
