/**
 * System Routes
 * Handles system-level operations (mouse, keyboard, screen) using xdotool
 * These operations are global and not browser-specific
 */

import { Router } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';

const router = Router();
const execAsync = promisify(exec);

// Helper function for responses
const successResponse = (res, data) => {
  res.json({ success: true, ...data });
};

const errorResponse = (res, message, statusCode = 500) => {
  res.status(statusCode).json({ success: false, error: message });
};

// Async handler wrapper
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/**
 * POST /system/screen
 * Take a system screenshot
 */
router.post('/screen', asyncHandler(async (req, res) => {
  try {
    // Take screenshot using scrot or import command
    const { stdout } = await execAsync('DISPLAY=:99 import -window root -encode png - | base64');
    const screenshot = `data:image/png;base64,${stdout.trim()}`;
    
    return res.json({
      success: true,
      screenshot
    });
  } catch (error) {
    return errorResponse(res, `Failed to take screenshot: ${error.message}`, 500);
  }
}));

/**
 * GET /system/screen
 * Get current screen status
 */
router.get('/screen', asyncHandler(async (req, res) => {
  try {
    // Get system screen dimensions
    const { stdout } = await execAsync('DISPLAY=:99 xdpyinfo | grep dimensions');
    const match = stdout.match(/(\d+)x(\d+)/);
    
    if (!match) {
      return errorResponse(res, 'Could not determine screen dimensions', 500);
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
    return errorResponse(res, `Failed to get screen info: ${error.message}`, 500);
  }
}));

/**
 * POST /system/mouse/move
 * Move system mouse to coordinates
 */
router.post('/mouse/move', asyncHandler(async (req, res) => {
  const { x, y } = req.body;
  
  if (x === undefined || y === undefined) {
    return errorResponse(res, 'x and y coordinates are required', 400);
  }
  
  try {
    await execAsync(`DISPLAY=:99 xdotool mousemove ${x} ${y}`);
    
    return res.json({
      success: true,
      x,
      y
    });
  } catch (error) {
    return errorResponse(res, `Failed to move mouse: ${error.message}`, 500);
  }
}));

/**
 * POST /system/mouse/click
 * Click system mouse
 */
router.post('/mouse/click', asyncHandler(async (req, res) => {
  const { x, y, button = 1, clicks = 1 } = req.body;
  
  if (x === undefined || y === undefined) {
    return errorResponse(res, 'x and y coordinates are required', 400);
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
    return errorResponse(res, `Failed to click mouse: ${error.message}`, 500);
  }
}));

/**
 * POST /system/mouse/drag
 * Drag system mouse from point A to B
 */
router.post('/mouse/drag', asyncHandler(async (req, res) => {
  const { fromX, fromY, toX, toY, button = 1 } = req.body;
  
  if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
    return errorResponse(res, 'fromX, fromY, toX, toY coordinates are required', 400);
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
    return errorResponse(res, `Failed to drag mouse: ${error.message}`, 500);
  }
}));

/**
 * POST /system/mouse/scroll
 * Scroll system mouse
 */
router.post('/mouse/scroll', asyncHandler(async (req, res) => {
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
    return errorResponse(res, `Failed to scroll: ${error.message}`, 500);
  }
}));

/**
 * POST /system/keyboard/type
 * Type text at system level
 */
router.post('/keyboard/type', asyncHandler(async (req, res) => {
  const { text } = req.body;
  
  if (!text) {
    return errorResponse(res, 'text is required', 400);
  }
  
  try {
    // Escape special characters for shell
    const escapedText = text.replace(/'/g, "'\"'\"'");
    await execAsync(`DISPLAY=:99 xdotool type '${escapedText}'`);
    
    return res.json({
      success: true,
      typed: text
    });
  } catch (error) {
    return errorResponse(res, `Failed to type text: ${error.message}`, 500);
  }
}));

/**
 * POST /system/keyboard/key
 * Press key combination at system level
 */
router.post('/keyboard/key', asyncHandler(async (req, res) => {
  const { key, modifiers = [] } = req.body;
  
  if (!key) {
    return errorResponse(res, 'key is required', 400);
  }
  
  try {
    // Build key combination string
    let keyString = key;
    if (modifiers.length > 0) {
      keyString = modifiers.join('+') + '+' + key;
    }
    
    // Map common key names
    keyString = keyString.replace(/Alt\+Tab/g, 'alt+Tab');
    keyString = keyString.replace(/Ctrl\+/g, 'ctrl+');
    keyString = keyString.replace(/Cmd\+/g, 'cmd+');
    keyString = keyString.replace(/Shift\+/g, 'shift+');
    
    await execAsync(`DISPLAY=:99 xdotool key ${keyString}`);
    
    return res.json({
      success: true,
      key: keyString
    });
  } catch (error) {
    return errorResponse(res, `Failed to press key: ${error.message}`, 500);
  }
}));

/**
 * GET /system/mouse/position
 * Get current mouse position
 */
router.get('/mouse/position', asyncHandler(async (req, res) => {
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
    return errorResponse(res, `Failed to get mouse position: ${error.message}`, 500);
  }
}));

/**
 * GET /system/screen/info
 * Get screen information
 */
router.get('/screen/info', asyncHandler(async (req, res) => {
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
    return errorResponse(res, `Failed to get screen info: ${error.message}`, 500);
  }
}));

/**
 * POST /system/window/activate
 * Activate (bring to front) a browser window
 */
router.post('/window/activate', asyncHandler(async (req, res) => {
  const { browserId } = req.body;

  try {
    // Try to find and activate Chrome/Chromium window
    // If browserId is provided, we could try to match window title, but for now
    // we'll just activate the first Chrome window found
    const searchName = browserId ? `*${browserId}*` : 'Chrome';

    // First, try to find the window
    let { stdout: windowId } = await execAsync(`DISPLAY=:99 xdotool search --onlyvisible --class "Chrome" | head -1`).catch(() => ({ stdout: '' }));

    if (!windowId || windowId.trim() === '') {
      // Try with chromium
      windowId = (await execAsync(`DISPLAY=:99 xdotool search --onlyvisible --class "Chromium" | head -1`).catch(() => ({ stdout: '' }))).stdout;
    }

    if (windowId && windowId.trim() !== '') {
      // Activate the window
      await execAsync(`DISPLAY=:99 xdotool windowactivate ${windowId.trim()}`);

      return res.json({
        success: true,
        activated: true,
        windowId: windowId.trim()
      });
    } else {
      return errorResponse(res, 'No Chrome/Chromium window found', 404);
    }
  } catch (error) {
    return errorResponse(res, `Failed to activate window: ${error.message}`, 500);
  }
}));

export default router;