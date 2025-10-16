/**
 * GET /system/mouse/position
 * Get current mouse position
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'get',
  handler: async (req, res) => {
    try {
      const { stdout } = await execAsync(`DISPLAY=:99 xdotool getmouselocation --shell`);
      const lines = stdout.trim().split('\n');
      const position = {};

      lines.forEach(line => {
        const [key, value] = line.split('=');
        if (key === 'X') position.x = parseInt(value);
        if (key === 'Y') position.y = parseInt(value);
        if (key === 'SCREEN') position.screen = parseInt(value);
        if (key === 'WINDOW') position.window = value;
      });

      return res.json({
        success: true,
        ...position
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to get mouse position: ${error.message}`
      });
    }
  }
};
