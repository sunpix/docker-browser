/**
 * POST /system/window/activate
 * Activate (bring to front) a browser window
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default {
  method: 'post',
  handler: async (req, res) => {
    const { browserId } = req.body;

    try {
      // Try to find browser window - search for multiple browser types
      const browserClasses = ['Brave-browser', 'brave-browser', 'Chrome', 'Chromium', 'Google-chrome'];
      let windowId = '';
      let foundBrowser = '';

      for (const browserClass of browserClasses) {
        try {
          const result = await execAsync(`DISPLAY=:99 xdotool search --onlyvisible --class "${browserClass}" | head -1`);
          if (result.stdout && result.stdout.trim() !== '') {
            windowId = result.stdout.trim();
            foundBrowser = browserClass;
            break;
          }
        } catch (err) {
          // Continue to next browser type
          continue;
        }
      }

      if (windowId && windowId !== '') {
        // Activate the window
        await execAsync(`DISPLAY=:99 xdotool windowactivate ${windowId}`);

        return res.json({
          success: true,
          activated: true,
          windowId: windowId,
          browser: foundBrowser
        });
      } else {
        return res.status(404).json({
          success: false,
          error: 'No browser window found (tried: Brave, Chrome, Chromium)'
        });
      }
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `Failed to activate window: ${error.message}`
      });
    }
  }
};
