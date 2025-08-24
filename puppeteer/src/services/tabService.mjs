/**
 * Tab Service
 * Manages browser tabs with functional programming approach
 */

import crypto from 'crypto';
import { BrowserTab } from '../models/BrowserTab.mjs';
import { API_CONFIG } from '../config/browser.mjs';

// Tab storage
const tabs = new Map();

// Active tab tracking
let activeTabId = null;

/**
 * Generate a unique tab ID
 */
export const generateTabId = () => crypto.randomBytes(16).toString('hex');

/**
 * Get all tabs
 */
export const getAllTabs = () => tabs;

/**
 * Get tab by ID
 */
export const getTab = (tabId) => tabs.get(tabId);

/**
 * Check if tab exists
 */
export const tabExists = (tabId) => tabs.has(tabId);

/**
 * Get the current active tab ID
 */
export const getActiveTabId = () => activeTabId;

/**
 * Get the current active tab
 */
export const getActiveTab = () => activeTabId ? tabs.get(activeTabId) : null;

/**
 * Set the active tab
 */
export const setActiveTab = (tabId) => {
  if (tabId && tabs.has(tabId)) {
    activeTabId = tabId;
    return true;
  }
  return false;
};

/**
 * Add tab to storage
 */
export const addTab = (tabId, page) => {
  const tab = new BrowserTab(tabId, page, API_CONFIG.inactivityTimeout);
  tabs.set(tabId, tab);
  
  // Set as active tab if it's the first tab or no active tab is set
  if (!activeTabId || tabs.size === 1) {
    activeTabId = tabId;
  }
  
  return tab;
};

/**
 * Remove tab from storage
 */
export const removeTab = (tabId) => {
  const tab = tabs.get(tabId);
  if (tab) {
    tabs.delete(tabId);
    
    // If removing the active tab, set a new active tab
    if (activeTabId === tabId) {
      const remainingTabs = Array.from(tabs.keys());
      activeTabId = remainingTabs.length > 0 ? remainingTabs[0] : null;
    }
    
    return tab;
  }
  return null;
};

/**
 * Update tab page with a new page instance
 */
export const updateTabPage = (tabId, newPage) => {
  const tab = tabs.get(tabId);
  if (tab) {
    tab.page = newPage;
    return tab;
  }
  return null;
};

/**
 * Clear all tabs
 */
export const clearAllTabs = async () => {
  for (const [tabId, tab] of tabs) {
    try {
      if (tab.activityTimer) {
        clearTimeout(tab.activityTimer);
      }
      if (tab.page && !tab.page.isClosed()) {
        await tab.page.close();
      }
    } catch (error) {
      console.error(`Error closing tab ${tabId}:`, error);
    }
  }
  tabs.clear();
  activeTabId = null;
};

/**
 * Get the oldest tab (excluding default)
 */
export const getOldestTab = (excludeIds = ['default']) => {
  let oldestTab = null;
  let oldestTime = Date.now();
  
  for (const [tabId, tab] of tabs) {
    if (!excludeIds.includes(tabId) && tab.lastActivity < oldestTime) {
      oldestTime = tab.lastActivity;
      oldestTab = tab;
    }
  }
  
  return oldestTab;
};

/**
 * Cleanup old tabs when at capacity
 */
export const cleanupOldTabsIfNeeded = async () => {
  if (tabs.size >= API_CONFIG.maxTabs) {
    const oldestTab = getOldestTab();
    if (oldestTab) {
      await oldestTab.cleanup();
      removeTab(oldestTab.id);
    }
  }
};

/**
 * Get tab statistics
 */
export const getTabStats = () => ({
  total: tabs.size,
  maxTabs: API_CONFIG.maxTabs,
  activeTabId,
  tabs: Array.from(tabs.entries()).map(([tabId, tab]) => tab.getInfo())
});