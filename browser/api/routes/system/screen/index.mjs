/**
 * POST /system/screen
 * Take a system screenshot
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    try {
      // Take screenshot using scrot or import command
      const { stdout } = await execAsync('DISPLAY=:99 import -window root -encode png - | base64');
      const screenshot = `data:image/png;base64,${stdout.trim()}`;

      return res.json({
        success: true,
        screenshot
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to take screenshot: ${error.message}`
      });
    }
  }
};
