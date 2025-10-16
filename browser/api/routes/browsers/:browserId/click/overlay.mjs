/**
 * POST /browsers/:browserId/click/overlay
 * Click an overlay element by label
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { label, tabId } = req.body;

      if (!label) {
        return res.status(400).json({
          success: false,
          error: 'Overlay label is required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      // Find and click overlay element
      const clicked = await tab.page.evaluate((overlayLabel) => {
        const overlays = document.querySelectorAll('[data-overlay-label]');
        for (const overlay of overlays) {
          if (overlay.getAttribute('data-overlay-label') === overlayLabel) {
            // Get the actual element behind the overlay
            const rect = overlay.getBoundingClientRect();
            const element = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2
            );
            if (element) {
              element.click();
              return true;
            }
          }
        }
        return false;
      }, label);

      if (!clicked) {
        return res.status(404).json({
          success: false,
          error: `Overlay element "${label}" not found`
        });
      }

      res.json({
        success: true,
        clicked: true,
        label,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Click overlay error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
