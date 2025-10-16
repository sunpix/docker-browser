/**
 * POST /system/keyboard/type
 * Type text at system level
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { text } = req.body;

    if (!text) {
      return res.status(400).json({
        success: false,
        error: 'text is required'
      });
    }

    try {
      // Escape special characters for shell
      const escapedText = text.replace(/'/g, "'\"'\"'");
      await execAsync(`DISPLAY=:99 xdotool type '${escapedText}'`);

      return res.json({
        success: true,
        typed: text
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to type text: ${error.message}`
      });
    }
  }
};
