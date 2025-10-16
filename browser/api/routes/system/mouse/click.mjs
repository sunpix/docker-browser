/**
 * POST /system/mouse/click
 * Click system mouse
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { x, y, button = 1, clicks = 1 } = req.body;

    if (x === undefined || y === undefined) {
      return res.status(400).json({
        success: false,
        error: 'x and y coordinates are required'
      });
    }

    try {
      let command = `DISPLAY=:99 xdotool mousemove ${x} ${y}`;

      // Add click command
      if (clicks === 2) {
        command += ` click --repeat 2 --delay 100 ${button}`;
      } else {
        for (let i = 0; i < clicks; i++) {
          command += ` click ${button}`;
        }
      }

      await execAsync(command);

      return res.json({
        success: true,
        clicked: true,
        x,
        y,
        button,
        clicks
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to click mouse: ${error.message}`
      });
    }
  }
};
