/**
 * Tab Manager Middleware
 * Handles tab creation and retrieval logic
 */

import { 
  getTab, 
  tabExists, 
  generateTabId, 
  addTab, 
  cleanupOldTabsIfNeeded,
  getActiveTab,
  getActiveTabId,
  setActiveTab
} from '../services/tabService.mjs';
import { createNewPage, ensureBrowserRunning } from '../services/browserService.mjs';
import { errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';

/**
 * Extract tab ID from request
 */
const extractTabId = (req) => {
  return req.headers['x-tab-id'] || req.query.tabId;
};

/**
 * Handle existing tab retrieval
 */
const handleExistingTab = async (req, res, next, tabId) => {
  const existingTab = getTab(tabId);
  if (!existingTab) {
    return errorResponse(res, `Tab "${tabId}" not found`, 404);
  }
  
  // Ensure browser is still healthy when using existing tab
  await ensureBrowserRunning();
  
  // Check if the tab's page is still attached
  const isPageHealthy = await existingTab.isPageHealthy();
  if (!isPageHealthy) {
    console.log(`Tab ${tabId} page is detached, creating new page...`);
    try {
      // Create a new page to replace the detached one
      const newPage = await createNewPage();
      existingTab.page = newPage;
      console.log(`Tab ${tabId} page recreated`);
    } catch (error) {
      console.error(`Failed to recreate page for tab ${tabId}:`, error);
      return errorResponse(res, `Tab "${tabId}" page is detached and could not be recreated`, 500);
    }
  }
  
  existingTab.resetActivityTimer();
  req.tab = existingTab;
  req.tabId = tabId;
  return next();
};

/**
 * Handle active tab usage
 */
const handleActiveTab = async (req, res, next) => {
  const activeTab = getActiveTab();
  const activeTabId = getActiveTabId();
  
  if (!activeTab) {
    // No active tab exists, create a new one
    return await handleNewTabCreation(req, res, next);
  }
  
  // Use the existing active tab
  return await handleExistingTab(req, res, next, activeTabId);
};

/**
 * Handle new tab creation
 */
const handleNewTabCreation = async (req, res, next) => {
  const tabId = generateTabId();
  
  try {
    // Ensure browser is running before creating new tab
    await ensureBrowserRunning();
    
    // Clean up old tabs if needed
    await cleanupOldTabsIfNeeded();
    
    // Create new page
    const page = await createNewPage();
    const tab = addTab(tabId, page);
    
    tab.resetActivityTimer();
    req.tab = tab;
    req.tabId = tabId;
    
    console.log(`Created new tab: ${tabId}`);
    return next();
  } catch (error) {
    console.error('Failed to create new tab:', error);
    return errorResponse(res, 'Failed to create new tab', 500, error.message);
  }
};

/**
 * Main tab manager middleware
 * Gets existing tab or uses active tab based on request
 */
export const tabManager = asyncHandler(async (req, res, next) => {
  const tabId = extractTabId(req);
  const wasTabIdProvided = !!tabId;
  
  // If specific tabId provided, validate it exists
  if (wasTabIdProvided) {
    // Set this tab as active when explicitly used
    setActiveTab(tabId);
    return await handleExistingTab(req, res, next, tabId);
  }
  
  // No tabId provided, use active tab or create new one
  return await handleActiveTab(req, res, next);
});