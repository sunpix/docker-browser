/**
 * POST /browsers/:browserId/click/link
 * Click a link by its text content
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { text, tabId, exact = false } = req.body;

      if (!text) {
        return res.status(400).json({
          success: false,
          error: 'Link text is required'
        });
      }

      const tab = tabManager.getTab(browserId, tabId);

      // Find and click link by text
      const clicked = await tab.page.evaluate((linkText, exactMatch) => {
        const links = Array.from(document.querySelectorAll('a'));
        const link = links.find(a => {
          const text = a.textContent || a.innerText || '';
          return exactMatch ?
            text.trim() === linkText :
            text.toLowerCase().includes(linkText.toLowerCase());
        });

        if (link) {
          link.click();
          return true;
        }
        return false;
      }, text, exact);

      if (!clicked) {
        return res.status(404).json({
          success: false,
          error: `Link with text "${text}" not found`
        });
      }

      res.json({
        success: true,
        clicked: true,
        linkText: text,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Click link error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
