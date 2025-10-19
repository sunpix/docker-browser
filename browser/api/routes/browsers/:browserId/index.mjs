/**
 * /browsers/:browserId
 * Individual browser resource endpoints
 */

import * as browserManager from '../../../services/browserManager.mjs';

/**
 * GET /browsers/:browserId
 * Get detailed browser information
 */
async function getBrowser(req, res) {
  try {
    const { browserId } = req.params;
    const browserDetails = await browserManager.getBrowserDetails(browserId);

    if (!browserDetails) {
      return res.status(404).json({
        success: false,
        error: `Browser '${browserId}' not found`
      });
    }

    res.json({
      success: true,
      ...browserDetails
    });
  } catch (error) {
    console.error('Get browser details error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * DELETE /browsers/:browserId
 * Delete a browser instance
 */
async function deleteBrowser(req, res) {
  try {
    const { browserId } = req.params;
    const { keepUserData = true } = req.body;

    const result = await browserManager.deleteBrowser(browserId, keepUserData);

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Delete browser error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * PATCH /browsers/:browserId
 * Update browser configuration (requires restart)
 */
async function updateBrowser(req, res) {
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

export default [
  { method: 'get', handler: getBrowser },
  { method: 'delete', handler: deleteBrowser },
  { method: 'patch', handler: updateBrowser }
];
