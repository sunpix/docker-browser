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

      // Get cleaned HTML content
      const html = await tab.page.evaluate(() => {
        // Remove script and style elements
        const scripts = document.querySelectorAll('script, style');
        scripts.forEach(el => el.remove());

        // Get main content or body
        const main = document.querySelector('main, article, [role="main"]') || document.body;
        return main.innerHTML;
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
