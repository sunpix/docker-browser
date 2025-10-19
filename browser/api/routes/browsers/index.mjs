/**
 * /browsers
 * Browser collection endpoints
 */

import * as browserManager from '../../services/browserManager.mjs';

/**
 * GET /browsers
 * List all active browsers
 */
async function listBrowsers(req, res) {
  try {
    const browsers = await browserManager.listBrowsers();

    res.json({
      success: true,
      browsers,
      total: browsers.length
    });
  } catch (error) {
    console.error('List browsers error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * POST /browsers
 * Create a new browser instance
 */
async function createBrowser(req, res) {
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

export default [
  { method: 'get', handler: listBrowsers },
  { method: 'post', handler: createBrowser }
];
