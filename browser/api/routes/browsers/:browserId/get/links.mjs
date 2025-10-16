/**
 * POST /browsers/:browserId/get/links
 * Get all links from the page
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      const links = await tab.page.evaluate(() => {
        const anchors = Array.from(document.querySelectorAll('a[href]'));
        return anchors.map(a => ({
          href: a.href,
          text: (a.textContent || a.innerText || '').trim(),
          title: a.title || '',
          target: a.target || ''
        }));
      });

      res.json({
        success: true,
        links,
        total: links.length,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Get links error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
