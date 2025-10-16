/**
 * POST /browsers/:browserId/key
 * Press a key or key combination
 */

import * as tabManager from '../../../services/multiBrowserTabManager.mjs';

export default {
  method: 'post',
  handler: async (req, res) => {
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
  }
};
