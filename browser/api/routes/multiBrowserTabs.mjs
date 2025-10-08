/**
 * Tab Management Routes for Multi-Browser System
 * Handles tab operations within browser instances
 */

import { Router } from 'express';
import * as tabManager from '../services/multiBrowserTabManager.mjs';

const router = Router({ mergeParams: true }); // Important: mergeParams to access :browserId

/**
 * POST /browsers/:browserId/tabs
 * Create a new tab in the browser
 */
router.post('/', async (req, res) => {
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
});

/**
 * GET /browsers/:browserId/tabs
 * List all tabs in the browser
 */
router.get('/', async (req, res) => {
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
});

/**
 * GET /browsers/:browserId/tabs/:tabId
 * Get tab details
 */
router.get('/:tabId', async (req, res) => {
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
});

/**
 * DELETE /browsers/:browserId/tabs/:tabId
 * Close a specific tab
 */
router.delete('/:tabId', async (req, res) => {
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
});

/**
 * DELETE /browsers/:browserId/tabs
 * Close all tabs in the browser
 */
router.delete('/', async (req, res) => {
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
});

/**
 * POST /browsers/:browserId/tabs/:tabId/activate
 * Switch to a specific tab (make it active)
 */
router.post('/:tabId/activate', async (req, res) => {
  try {
    const { browserId, tabId } = req.params;
    const result = tabManager.switchToTab(browserId, tabId);
    
    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Activate tab error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

export default router;