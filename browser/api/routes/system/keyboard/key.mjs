/**
 * POST /system/keyboard/key
 * Press key combination at system level
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { key, modifiers = [] } = req.body;

    if (!key) {
      return res.status(400).json({
        success: false,
        error: 'key is required'
      });
    }

    try {
      // Build key combination string
      let keyString = key;
      if (modifiers.length > 0) {
        keyString = modifiers.join('+') + '+' + key;
      }

      // Map common key names
      keyString = keyString.replace(/Alt\+Tab/g, 'alt+Tab');
      keyString = keyString.replace(/Ctrl\+/g, 'ctrl+');
      keyString = keyString.replace(/Cmd\+/g, 'cmd+');
      keyString = keyString.replace(/Shift\+/g, 'shift+');

      await execAsync(`DISPLAY=:99 xdotool key ${keyString}`);

      return res.json({
        success: true,
        key: keyString
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to press key: ${error.message}`
      });
    }
  }
};
