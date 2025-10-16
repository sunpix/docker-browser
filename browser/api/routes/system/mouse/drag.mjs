/**
 * POST /system/mouse/drag
 * Drag system mouse from point A to B
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { fromX, fromY, toX, toY, button = 1 } = req.body;

    if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
      return res.status(400).json({
        success: false,
        error: 'fromX, fromY, toX, toY coordinates are required'
      });
    }

    try {
      const command = `DISPLAY=:99 xdotool mousemove ${fromX} ${fromY} mousedown ${button} mousemove ${toX} ${toY} mouseup ${button}`;
      await execAsync(command);

      return res.json({
        success: true,
        dragged: true,
        from: { x: fromX, y: fromY },
        to: { x: toX, y: toY }
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to drag mouse: ${error.message}`
      });
    }
  }
};
