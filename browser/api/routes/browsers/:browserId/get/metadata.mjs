/**
 * POST /browsers/:browserId/get/metadata
 * Get page metadata
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      const metadata = await tab.page.evaluate(() => {
        const getMeta = (name) => {
          const element = document.querySelector(`meta[name="${name}"], meta[property="${name}"]`);
          return element ? element.getAttribute('content') : null;
        };

        return {
          title: document.title,
          url: window.location.href,
          description: getMeta('description') || getMeta('og:description'),
          keywords: getMeta('keywords'),
          author: getMeta('author'),
          viewport: getMeta('viewport'),
          charset: document.characterSet,
          language: document.documentElement.lang,
          ogTitle: getMeta('og:title'),
          ogDescription: getMeta('og:description'),
          ogImage: getMeta('og:image'),
          ogUrl: getMeta('og:url'),
          twitterCard: getMeta('twitter:card'),
          twitterTitle: getMeta('twitter:title'),
          twitterDescription: getMeta('twitter:description'),
          twitterImage: getMeta('twitter:image')
        };
      });

      res.json({
        success: true,
        metadata,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('Get metadata error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
