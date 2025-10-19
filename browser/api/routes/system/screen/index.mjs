/**
 * /system/screen
 * System screen endpoints
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * GET /system/screen
 * Get current screen status
 */
async function getScreen(req, res) {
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

/**
 * POST /system/screen
 * Take a system screenshot
 */
async function takeScreenshot(req, res) {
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

export default [
  { method: 'get', handler: getScreen },
  { method: 'post', handler: takeScreenshot }
];
