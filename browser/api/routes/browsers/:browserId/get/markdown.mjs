/**
 * POST /browsers/:browserId/get/markdown
 * Get page content as markdown
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';
import TurndownService from 'turndown';

const turndownService = new TurndownService();

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      // Get cleaned HTML content (without modifying the actual page)
      const html = await tab.page.evaluate(() => {
        // Get main content or body
        const main = document.querySelector('main, article, [role="main"]') || document.body;

        // Clone the content so we don't modify the actual page
        const clone = main.cloneNode(true);

        // Remove script and style elements from the CLONE only
        const scripts = clone.querySelectorAll('script, style');
        scripts.forEach(el => el.remove());

        return clone.innerHTML;
      });

      // Convert to markdown
      const markdown = turndownService.turndown(html);

      res.json({
        success: true,
        markdown,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Get markdown error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
