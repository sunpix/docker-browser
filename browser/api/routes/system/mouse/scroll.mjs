/**
 * POST /system/mouse/scroll
 * Scroll system mouse
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { direction = 'down', clicks = 5 } = req.body;

    try {
      // Scroll direction: up = button 4, down = button 5
      const scrollButton = direction === 'up' ? 4 : 5;

      let command = `DISPLAY=:99 xdotool`;
      for (let i = 0; i < clicks; i++) {
        command += ` click ${scrollButton}`;
      }

      await execAsync(command);

      return res.json({
        success: true,
        scrolled: direction,
        clicks
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to scroll: ${error.message}`
      });
    }
  }
};
