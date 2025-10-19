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
            // Temporarily hide the overlay to get the element behind it
            const originalDisplay = overlay.style.display;
            const originalPointerEvents = overlay.style.pointerEvents;
            overlay.style.display = 'none';

            try {
              // Get the actual element behind the overlay
              const rect = overlay.getBoundingClientRect();
              const element = document.elementFromPoint(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2
              );

              // Restore overlay visibility
              overlay.style.display = originalDisplay;
              overlay.style.pointerEvents = originalPointerEvents;

              if (element && typeof element.click === 'function') {
                element.click();
                return true;
              } else if (element) {
                // If element doesn't have click method, try creating a click event
                const clickEvent = new MouseEvent('click', {
                  view: window,
                  bubbles: true,
                  cancelable: true
                });
                element.dispatchEvent(clickEvent);
                return true;
              }
            } catch (err) {
              // Restore overlay visibility on error
              overlay.style.display = originalDisplay;
              overlay.style.pointerEvents = originalPointerEvents;
              throw err;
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
