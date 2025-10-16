/**
 * GET /system/screen/info
 * Get screen information
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const { stdout } = await execAsync(`DISPLAY=:99 xdpyinfo | grep dimensions`);
      const match = stdout.match(/dimensions:\s+(\d+)x(\d+)/);

      if (match) {
        return res.json({
          success: true,
          width: parseInt(match[1]),
          height: parseInt(match[2]),
          displays: 1
        });
      } else {
        throw new Error('Could not parse screen dimensions');
      }
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to get screen info: ${error.message}`
      });
    }
  }
};
