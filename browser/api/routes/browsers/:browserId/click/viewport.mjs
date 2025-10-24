/**
 * POST /browsers/:browserId/click/viewport
 * Click at viewport coordinates
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { x, y, tabId, button = 'left', clickCount = 1 } = req.body;

      if (x === undefined || y === undefined) {
        return res.status(400).json({
          success: false,
          error: 'Coordinates x and y are required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      // Add visual feedback before clicking
      await tab.page.evaluate((clickX, clickY) => {
        // Create a visual indicator at the click position
        const indicator = document.createElement('div');
        indicator.style.cssText = `
          position: fixed;
          left: ${clickX}px;
          top: ${clickY}px;
          width: 20px;
          height: 20px;
          margin-left: -10px;
          margin-top: -10px;
          border: 3px solid rgba(0, 122, 255, 0.8);
          border-radius: 50%;
          pointer-events: none;
          z-index: 2147483647;
          animation: clickPulse 0.6s ease-out;
        `;

        // Add keyframe animation if not already present
        if (!document.getElementById('click-feedback-style')) {
          const style = document.createElement('style');
          style.id = 'click-feedback-style';
          style.textContent = `
            @keyframes clickPulse {
              0% {
                transform: scale(0.5);
                opacity: 1;
                background-color: rgba(0, 122, 255, 0.4);
              }
              50% {
                transform: scale(1.2);
                opacity: 0.8;
              }
              100% {
                transform: scale(2);
                opacity: 0;
              }
            }
          `;
          document.head.appendChild(style);
        }

        document.body.appendChild(indicator);

        // Remove indicator after animation completes
        setTimeout(() => {
          indicator.remove();
        }, 600);
      }, x, y);

      // Perform the actual click
      await tab.page.mouse.click(x, y, { button, clickCount });

      res.json({
        success: true,
        clicked: true,
        coordinates: { x, y },
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Click viewport error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
