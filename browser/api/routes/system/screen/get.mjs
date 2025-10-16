/**
 * GET /system/screen
 * Get current screen status
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      // Get system screen dimensions
      const { stdout } = await execAsync('DISPLAY=:99 xdpyinfo | grep dimensions');
      const match = stdout.match(/(\d+)x(\d+)/);

      if (!match) {
        return res.status(500).json({
          success: false,
          error: 'Could not determine screen dimensions'
        });
      }

      const width = parseInt(match[1]);
      const height = parseInt(match[2]);

      return res.json({
        success: true,
        available: true,
        width,
        height
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to get screen info: ${error.message}`
      });
    }
  }
};
