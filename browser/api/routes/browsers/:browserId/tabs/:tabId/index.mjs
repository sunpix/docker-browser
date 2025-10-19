/**
 * /browsers/:browserId/tabs/:tabId
 * Individual tab resource endpoints
 */

import * as tabManager from '../../../../../services/multiBrowserTabManager.mjs';

/**
 * GET /browsers/:browserId/tabs/:tabId
 * Get tab details
 */
async function getTab(req, res) {
  try {
    const { browserId, tabId } = req.params;
    const tabDetails = await tabManager.getTabDetails(browserId, tabId);

    if (!tabDetails) {
      return res.status(404).json({
        success: false,
        error: `Tab '${tabId}' not found in browser '${browserId}'`
      });
    }

    res.json({
      success: true,
      ...tabDetails
    });
  } catch (error) {
    console.error('Get tab details error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * DELETE /browsers/:browserId/tabs/:tabId
 * Close a specific tab
 */
async function deleteTab(req, res) {
  try {
    const { browserId, tabId } = req.params;
    const result = await tabManager.closeTab(browserId, tabId);

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Close tab error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
}

export default [
  { method: 'get', handler: getTab },
  { method: 'delete', handler: deleteTab }
];
