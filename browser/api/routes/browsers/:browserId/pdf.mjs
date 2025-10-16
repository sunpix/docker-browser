/**
 * POST /browsers/:browserId/pdf
 * Generate PDF from the page
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { tabId, format = 'A4', printBackground = true } = req.body;

      const tab = tabManager.getTab(browserId, tabId);

      const pdf = await tab.page.pdf({
        format,
        printBackground,
        encoding: 'base64'
      });

      const pdfData = `data:application/pdf;base64,${pdf}`;

      res.json({
        success: true,
        pdf: pdfData,
        tabId: tab.tabId
      });
    } catch (error) {
      console.error('PDF generation error:', error);
      const statusCode = error.message.includes('not found') ? 404 : 500;
      res.status(statusCode).json({
        success: false,
        error: error.message
      });
    }
  }
};
