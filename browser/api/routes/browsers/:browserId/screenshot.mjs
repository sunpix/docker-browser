/**
 * POST /browsers/:browserId/screenshot
 * Take a screenshot of the page
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId, fullPage = false, clip } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      const options = {
        encoding: 'base64',
        fullPage
      };

      if (clip) {
        options.clip = clip; // { x, y, width, height }
      }

      const screenshot = await tab.page.screenshot(options);
      const screenshotData = `data:image/png;base64,${screenshot}`;

      res.json({
        success: true,
        screenshot: screenshotData,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Screenshot error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
