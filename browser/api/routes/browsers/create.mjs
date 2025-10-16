/**
 * POST /browsers
 * Create a new browser instance
 */

import * as browserManager from '../../services/browserManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      const { name, config } = req.body;

      if (!name) {
        return res.status(400).json({
          success: false,
          error: 'Browser name is required'
        });
      }

      const result = await browserManager.createBrowser(name, config);

      res.json({
        success: true,
        ...result
      });
    } catch (error) {
      console.error('Create browser error:', error);
      res.status(400).json({
        success: false,
        error: error.message
      });
    }
  }
};
