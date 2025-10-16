/**
 * POST /browsers/:browserId/overlay
 * Create overlay screenshot with clickable element labels
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId } = req.body;
      

      const tab = tabManager.getTab(browserId, tabId);

      // Inject overlay labels
      const elements = await tab.page.evaluate(() => {
        // Remove existing overlays
        document.querySelectorAll('.browser-api-overlay').forEach(el => el.remove());

        // Find clickable elements
        const clickable = document.querySelectorAll('a, button, input, select, textarea, [onclick], [role="button"]');
        const overlayElements = [];

        clickable.forEach((el, index) => {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight) {
            const label = `A${index + 1}`;

            // Create overlay
            const overlay = document.createElement('div');
            overlay.className = 'browser-api-overlay';
            overlay.setAttribute('data-overlay-label', label);
            overlay.style.cssText = `
              position: absolute;
              left: ${rect.left + window.scrollX}px;
              top: ${rect.top + window.scrollY}px;
              background: rgba(255, 0, 0, 0.3);
              border: 2px solid red;
              color: white;
              font-weight: bold;
              font-size: 12px;
              padding: 2px 4px;
              z-index: 999999;
              pointer-events: none;
            `;
            overlay.textContent = label;
            document.body.appendChild(overlay);

            overlayElements.push({
              label,
              text: el.textContent?.trim() || '',
              selector: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : ''),
              type: el.tagName.toLowerCase()
            });
          }
        });

        return overlayElements;
      });

      // Take screenshot with overlays
      const screenshot = await tab.page.screenshot({ encoding: 'base64' });
      const screenshotData = `data:image/png;base64,${screenshot}`;

      // Remove overlays
      await tab.page.evaluate(() => {
        document.querySelectorAll('.browser-api-overlay').forEach(el => el.remove());
      });

      res.json({
        success: true,
        screenshot: screenshotData,
        elements,
        tabId: tab.tabId
      });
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
