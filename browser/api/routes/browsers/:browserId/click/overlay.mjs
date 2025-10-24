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
            // Get the bounding rect BEFORE hiding the overlay
            const rect = overlay.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;

            // Temporarily hide the overlay to get the element behind it
            const originalDisplay = overlay.style.display;
            const originalPointerEvents = overlay.style.pointerEvents;
            overlay.style.display = 'none';

            try {
              // Get the actual element behind the overlay using the saved coordinates
              const element = document.elementFromPoint(centerX, centerY);

              // Restore overlay visibility
              overlay.style.display = originalDisplay;
              overlay.style.pointerEvents = originalPointerEvents;

              if (!element) {
                console.error('No element found at overlay position', { centerX, centerY, overlayLabel });
                return false;
              }

              console.log('Found element behind overlay:', element.tagName, element.className, element.id);

              if (typeof element.click === 'function') {
                element.click();
              } else {
                // If element doesn't have click method, try creating a click event
                const clickEvent = new MouseEvent('click', {
                  view: window,
                  bubbles: true,
                  cancelable: true
                });
                element.dispatchEvent(clickEvent);
              }

              // For input elements, explicitly focus them
              const focusableElements = ['INPUT', 'TEXTAREA', 'SELECT'];
              if (focusableElements.includes(element.tagName) && typeof element.focus === 'function') {
                element.focus();
                console.log('Focused input element:', element.tagName);
              }

              return true;
            } catch (err) {
              // Restore overlay visibility on error
              overlay.style.display = originalDisplay;
              overlay.style.pointerEvents = originalPointerEvents;
              console.error('Error clicking overlay element:', err);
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
