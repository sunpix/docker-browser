/**
 * POST /browsers/:browserId/reload
 * Reload the current page
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId, waitUntil = 'networkidle2' } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      await tab.page.reload({ waitUntil });

      const currentUrl = tab.page.url();
      const title = await tab.page.title();
      tabManager.updateTabInfo(browserId, tab.tabId, currentUrl, title);

      res.json({
        success: true,
        url: currentUrl,
        title,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Reload error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
