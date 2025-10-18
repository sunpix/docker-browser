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

      // Toggle overlay labels
      const result = await tab.page.evaluate(() => {
        // Check if overlays already exist
        const existingOverlays = document.querySelectorAll('.browser-api-overlay');

        if (existingOverlays.length > 0) {
          // Remove existing overlays
          existingOverlays.forEach(el => el.remove());
          return { active: false, count: 0 };
        } else {
          // Create new overlays
          const clickable = document.querySelectorAll('a, button, input, select, textarea, [onclick], [role="button"]');
          const overlayElements = [];
          let labelCounter = 1;

          clickable.forEach((el) => {
            const rect = el.getBoundingClientRect();
            // Check if element is visible in viewport
            if (rect.width > 0 && rect.height > 0 &&
                rect.top >= 0 && rect.left >= 0 &&
                rect.top < window.innerHeight && rect.left < window.innerWidth) {
              const label = labelCounter.toString();
              labelCounter++;

              // Store reference to original element
              const overlay = document.createElement('div');
              overlay.className = 'browser-api-overlay';
              overlay.setAttribute('data-overlay-label', label);
              overlay.setAttribute('data-element-type', el.tagName.toLowerCase());

              // Store reference to track element for re-positioning on scroll
              overlay._trackedElement = el;

              overlay.style.cssText = `
                position: fixed;
                left: ${rect.left}px;
                top: ${rect.top}px;
                width: ${rect.width}px;
                height: ${rect.height}px;
                border: 2px solid rgba(255, 0, 0, 0.8);
                box-sizing: border-box;
                z-index: 2147483647;
                pointer-events: none;
                transition: all 0.1s ease-out;
              `;

              // Create label badge
              const badge = document.createElement('div');
              badge.style.cssText = `
                position: absolute;
                top: -2px;
                left: -2px;
                background: rgba(255, 0, 0, 0.9);
                color: white;
                font-weight: bold;
                font-size: 11px;
                font-family: monospace;
                padding: 2px 6px;
                border-radius: 3px;
                line-height: 1;
                white-space: nowrap;
              `;
              badge.textContent = label;
              overlay.appendChild(badge);

              document.body.appendChild(overlay);

              overlayElements.push({
                label,
                text: el.textContent?.trim().substring(0, 100) || '',
                selector: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : el.className ? `.${el.className.split(' ')[0]}` : ''),
                type: el.tagName.toLowerCase(),
                href: el.href || null
              });
            }
          });

          // Add scroll listener to update overlay positions
          if (!window._overlayScrollListener) {
            window._overlayScrollListener = () => {
              const overlays = document.querySelectorAll('.browser-api-overlay');
              overlays.forEach(overlay => {
                const el = overlay._trackedElement;
                if (el) {
                  const rect = el.getBoundingClientRect();
                  // Update position or hide if out of viewport
                  if (rect.width > 0 && rect.height > 0 &&
                      rect.top >= -rect.height && rect.left >= -rect.width &&
                      rect.top < window.innerHeight + rect.height &&
                      rect.left < window.innerWidth + rect.width) {
                    overlay.style.display = 'block';
                    overlay.style.left = rect.left + 'px';
                    overlay.style.top = rect.top + 'px';
                    overlay.style.width = rect.width + 'px';
                    overlay.style.height = rect.height + 'px';
                  } else {
                    overlay.style.display = 'none';
                  }
                }
              });
            };

            window.addEventListener('scroll', window._overlayScrollListener, { passive: true });
            window.addEventListener('resize', window._overlayScrollListener, { passive: true });
          }

          return { active: true, count: overlayElements.length, elements: overlayElements };
        }
      });

      res.json({
        success: true,
        active: result.active,
        count: result.count,
        elements: result.elements || [],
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
