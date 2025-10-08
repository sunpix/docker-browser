/**
 * Browser Interaction Routes
 * Handles clicking, typing, and keyboard interactions for browser instances
 */

import { Router } from 'express';
import * as tabManager from '../services/multiBrowserTabManager.mjs';

const router = Router({ mergeParams: true });

/**
 * POST /browsers/:browserId/click/viewport
 * Click at viewport coordinates
 */
router.post('/click/viewport', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { x, y, tabId, button = 'left', clickCount = 1 } = req.body;
    
    if (x === undefined || y === undefined) {
      return res.status(400).json({
        success: false,
        error: 'Coordinates x and y are required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.mouse.click(x, y, { button, clickCount });
    
    res.json({
      success: true,
      clicked: true,
      coordinates: { x, y },
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Click viewport error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/click/element
 * Click on a DOM element by selector
 */
router.post('/click/element', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { selector, tabId, button = 'left', clickCount = 1 } = req.body;
    
    if (!selector) {
      return res.status(400).json({
        success: false,
        error: 'Element selector is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    // Wait for element and click
    await tab.page.waitForSelector(selector, { timeout: 5000 });
    await tab.page.click(selector, { button, clickCount });
    
    res.json({
      success: true,
      clicked: true,
      selector,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Click element error:', error);
    
    if (error.message.includes('waiting for selector')) {
      return res.status(404).json({
        success: false,
        error: `Element not found: ${req.body.selector}`
      });
    }
    
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/click/link
 * Click a link by its text content
 */
router.post('/click/link', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { text, tabId, exact = false } = req.body;
    
    if (!text) {
      return res.status(400).json({
        success: false,
        error: 'Link text is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    // Find and click link by text
    const clicked = await tab.page.evaluate((linkText, exactMatch) => {
      const links = Array.from(document.querySelectorAll('a'));
      const link = links.find(a => {
        const text = a.textContent || a.innerText || '';
        return exactMatch ? 
          text.trim() === linkText : 
          text.toLowerCase().includes(linkText.toLowerCase());
      });
      
      if (link) {
        link.click();
        return true;
      }
      return false;
    }, text, exact);
    
    if (!clicked) {
      return res.status(404).json({
        success: false,
        error: `Link with text "${text}" not found`
      });
    }
    
    res.json({
      success: true,
      clicked: true,
      linkText: text,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Click link error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/click/overlay
 * Click an overlay element by label
 */
router.post('/click/overlay', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { label, tabId } = req.body;
    
    if (!label) {
      return res.status(400).json({
        success: false,
        error: 'Overlay label is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    // Find and click overlay element
    const clicked = await tab.page.evaluate((overlayLabel) => {
      const overlays = document.querySelectorAll('[data-overlay-label]');
      for (const overlay of overlays) {
        if (overlay.getAttribute('data-overlay-label') === overlayLabel) {
          // Get the actual element behind the overlay
          const rect = overlay.getBoundingClientRect();
          const element = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2
          );
          if (element) {
            element.click();
            return true;
          }
        }
      }
      return false;
    }, label);
    
    if (!clicked) {
      return res.status(404).json({
        success: false,
        error: `Overlay element "${label}" not found`
      });
    }
    
    res.json({
      success: true,
      clicked: true,
      label,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Click overlay error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/type
 * Type text in the focused element
 */
router.post('/type', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { text, tabId, delay = 0 } = req.body;
    
    if (!text) {
      return res.status(400).json({
        success: false,
        error: 'Text is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.keyboard.type(text, { delay });
    
    res.json({
      success: true,
      typed: text,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Type error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/key
 * Press a key or key combination
 */
router.post('/key', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { key, tabId } = req.body;
    
    if (!key) {
      return res.status(400).json({
        success: false,
        error: 'Key is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    // Handle key combinations (e.g., Ctrl+A, Cmd+C)
    if (key.includes('+')) {
      const parts = key.split('+');
      const modifiers = parts.slice(0, -1).map(mod => {
        // Normalize modifier names for Puppeteer
        const modLower = mod.toLowerCase();
        if (modLower === 'ctrl') return 'Control';
        if (modLower === 'cmd' || modLower === 'meta') return 'Meta';
        if (modLower === 'alt') return 'Alt';
        if (modLower === 'shift') return 'Shift';
        return mod;
      });
      const actualKey = parts[parts.length - 1];
      
      // Press modifiers
      for (const mod of modifiers) {
        await tab.page.keyboard.down(mod);
      }
      
      // Press actual key
      await tab.page.keyboard.press(actualKey);
      
      // Release modifiers in reverse order
      for (const mod of modifiers.slice().reverse()) {
        await tab.page.keyboard.up(mod);
      }
    } else {
      // Single key press
      await tab.page.keyboard.press(key);
    }
    
    res.json({
      success: true,
      key,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Key press error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/mouse/move
 * Move mouse to coordinates
 */
router.post('/mouse/move', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { x, y, tabId } = req.body;
    
    if (x === undefined || y === undefined) {
      return res.status(400).json({
        success: false,
        error: 'Coordinates x and y are required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.mouse.move(x, y);
    
    res.json({
      success: true,
      position: { x, y },
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Mouse move error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/mouse/down
 * Press mouse button down
 */
router.post('/mouse/down', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { button = 'left', tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.mouse.down({ button });
    
    res.json({
      success: true,
      button,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Mouse down error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/mouse/up
 * Release mouse button
 */
router.post('/mouse/up', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { button = 'left', tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.mouse.up({ button });
    
    res.json({
      success: true,
      button,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Mouse up error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/focus
 * Focus on an element
 */
router.post('/focus', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { selector, tabId } = req.body;
    
    if (!selector) {
      return res.status(400).json({
        success: false,
        error: 'Selector is required'
      });
    }

    const tab = tabManager.getTab(browserId, tabId);
    
    await tab.page.focus(selector);
    
    res.json({
      success: true,
      focused: selector,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Focus error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

export default router;