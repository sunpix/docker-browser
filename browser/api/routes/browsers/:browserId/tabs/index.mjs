/**
 * /browsers/:browserId/tabs
 * Browser tabs collection endpoints
 */

import * as tabManager from '../../../../services/multiBrowserTabManager.mjs';

/**
 * GET /browsers/:browserId/tabs
 * List all tabs in the browser
 */
async function listTabs(req, res) {
  try {
    const { browserId } = req.params;
    const tabs = await tabManager.listTabs(browserId);

    res.json({
      success: true,
      tabs,
      total: tabs.length
    });
  } catch (error) {
    console.error('List tabs error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * POST /browsers/:browserId/tabs
 * Create a new tab in the browser
 */
async function createTab(req, res) {
  try {
    const { browserId } = req.params;
    const { tabId, url } = req.body;

    const result = await tabManager.createTab(browserId, tabId, url);

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Create tab error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 400;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * DELETE /browsers/:browserId/tabs
 * Close all tabs in the browser
 */
async function deleteAllTabs(req, res) {
  try {
    const { browserId } = req.params;
    const result = await tabManager.closeAllTabs(browserId);

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Close all tabs error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
}

export default [
  { method: 'get', handler: listTabs },
  { method: 'post', handler: createTab },
  { method: 'delete', handler: deleteAllTabs }
];
