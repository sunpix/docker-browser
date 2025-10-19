/**
 * POST /browsers/:browserId/overlay
 * Toggle overlay labels for clickable elements
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      // Check current overlay state
      if (tab.overlayEnabled) {
        // Disable overlay
        await tabManager.disableOverlay(browserId, tabId);

        res.json({
          success: true,
          active: false,
          count: 0,
          elements: [],
          tabId: tab.tabId
        });
      } else {
        // Enable overlay
        const result = await tabManager.enableOverlay(browserId, tabId);

        res.json({
          success: true,
          active: true,
          count: result.count || 0,
          elements: result.elements || [],
          tabId: tab.tabId
        });
      }
    } catch (error) {
      console.error('Overlay error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
