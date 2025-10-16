/**
 * POST /system/mouse/move
 * Move system mouse to coordinates
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { x, y } = req.body;

    if (x === undefined || y === undefined) {
      return res.status(400).json({
        success: false,
        error: 'x and y coordinates are required'
      });
    }

    try {
      await execAsync(`DISPLAY=:99 xdotool mousemove ${x} ${y}`);

      return res.json({
        success: true,
        x,
        y
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to move mouse: ${error.message}`
      });
    }
  }
};
