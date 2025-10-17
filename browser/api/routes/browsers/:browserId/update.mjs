/**
 * PATCH /browsers/:browserId
 * Update browser configuration (requires restart)
 */

import * as browserManager from '../../../services/browserManager.mjs';

export default {
  method: 'patch',
  handler: async (req, res) => {
    try {
      const { browserId } = req.params;
      const { config } = req.body;

      if (!browserId) {
        return res.status(400).json({
          success: false,
          error: 'Browser ID is required'
        });
      }

      if (!config) {
        return res.status(400).json({
          success: false,
          error: 'Config object is required'
        });
      }

      // Get current browser info
      const currentBrowser = browserManager.getBrowser(browserId);
      if (!currentBrowser) {
        return res.status(404).json({
          success: false,
          error: `Browser '${browserId}' not found`
        });
      }

      // Merge new config with existing config
      const updatedConfig = {
        ...currentBrowser.config,
        ...config
      };

      // Restart browser with new config (keeping user data)
      const result = await browserManager.updateBrowser(browserId, updatedConfig);

      res.json({
        success: true,
        message: `Browser '${browserId}' updated and restarted`,
        ...result
      });
    } catch (error) {
      console.error('Update browser error:', error);
      res.status(400).json({
        success: false,
        error: error.message
      });
    }
  }
};
