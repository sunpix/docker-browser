/**
 * Browser Management Routes
 * Handles creation, listing, and management of browser instances
 */

import { Router } from 'express';
import * as browserManager from '../services/browserManager.mjs';

const router = Router();

/**
 * POST /browsers
 * Create a new browser instance
 */
router.post('/', async (req, res) => {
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
});

/**
 * GET /browsers
 * List all active browsers
 */
router.get('/', async (req, res) => {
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
});

/**
 * GET /browsers/:browserId
 * Get detailed browser information
 */
router.get('/:browserId', async (req, res) => {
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
});

/**
 * DELETE /browsers/:browserId
 * Delete a browser instance
 */
router.delete('/:browserId', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { keepUserData = false } = req.body;
    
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
});

/**
 * POST /browsers/:browserId/restart
 * Restart a browser instance
 */
router.post('/:browserId/restart', async (req, res) => {
  try {
    const { browserId } = req.params;
    const result = await browserManager.restartBrowser(browserId);
    
    res.json({
      success: true,
      message: 'Browser restarted successfully',
      ...result
    });
  } catch (error) {
    console.error('Restart browser error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/clear
 * Clear browser data (cookies, cache, etc.)
 */
router.post('/:browserId/clear', async (req, res) => {
  try {
    const { browserId } = req.params;
    const options = req.body;
    
    const result = await browserManager.clearBrowserData(browserId, options);
    
    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Clear browser data error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /browsers/:browserId/status
 * Get browser health and status
 */
router.get('/:browserId/status', async (req, res) => {
  try {
    const { browserId } = req.params;
    const status = await browserManager.getBrowserStatus(browserId);
    
    if (!status) {
      return res.status(404).json({
        success: false,
        error: `Browser '${browserId}' not found`
      });
    }
    
    res.json({
      success: true,
      ...status
    });
  } catch (error) {
    console.error('Get browser status error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

export default router;