/**
 * System Routes
 * Handles system-level operations like screen resizing
 */

import { Router } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';
import { restartBrowser } from '../services/browserService.mjs';

const router = Router();
const execAsync = promisify(exec);

/**
 * Resize the X11 display screen
 */
router.post('/screen', async (req, res) => {
  try {
    const { width, height } = req.body;
    
    // Validate input
    if (!width || !height) {
      return errorResponse(res, 'Width and height are required', 400);
    }
    
    const screenWidth = parseInt(width);
    const screenHeight = parseInt(height);
    
    if (isNaN(screenWidth) || isNaN(screenHeight)) {
      return errorResponse(res, 'Width and height must be valid numbers', 400);
    }
    
    if (screenWidth < 800 || screenWidth > 3840 || screenHeight < 600 || screenHeight > 2160) {
      return errorResponse(res, 'Screen dimensions must be between 800x600 and 3840x2160', 400);
    }
    
    // Restart X11 display with new dimensions
    console.log(`Resizing virtual display to ${screenWidth}x${screenHeight}`);
    
    try {
      // Save browser and sessions state
      const { getBrowser } = await import('../services/browserService.mjs');
      const { getAllSessions } = await import('../services/sessionManager.mjs');
      const browser = getBrowser();
      const sessions = getAllSessions();
      
      // Save current URLs from all sessions
      const sessionUrls = new Map();
      for (const [sessionId, session] of sessions) {
        if (session && session.page) {
          try {
            const url = await session.page.url();
            sessionUrls.set(sessionId, url);
            console.log(`Saved URL for session ${sessionId}: ${url}`);
          } catch (e) {
            console.log(`Could not save URL for session ${sessionId}`);
          }
        }
      }
      
      // Update environment variables
      process.env.BROWSER_WINDOW_WIDTH = screenWidth.toString();
      process.env.BROWSER_WINDOW_HEIGHT = screenHeight.toString();
      
      // Execute resize script
      const resizeCommand = `/home/user/browser/resize-display.sh ${screenWidth} ${screenHeight}`;
      console.log(`Executing: ${resizeCommand}`);
      
      // Run resize script in background
      execAsync(resizeCommand).then(async ({ stdout, stderr }) => {
        console.log('Resize script output:', stdout);
        if (stderr) console.error('Resize script errors:', stderr);
        
        // Wait for display to stabilize
        await new Promise(resolve => setTimeout(resolve, 3000));
        
        // Reconnect browser to new display
        if (browser) {
          try {
            await restartBrowser();
          } catch (e) {
            console.log('Could not restart browser:', e.message);
          }
        }
      }).catch(error => {
        console.error('Resize script failed:', error);
      });
      
      // Return success immediately (resize happens in background)
      successResponse(res, {
        message: `Virtual display resizing to ${screenWidth}x${screenHeight}...`,
        system: {
          width: screenWidth,
          height: screenHeight
        },
        viewport: {
          width: null,
          height: null,
          note: "Actual viewport size will be determined by browser after resize"
        }
      });
    } catch (error) {
      console.error('Error initiating resize:', error.message);
      errorResponse(res, `Failed to resize display: ${error.message}`, 500);
    }
  } catch (error) {
    console.error('Error resizing screen:', error);
    errorResponse(res, `Failed to resize screen: ${error.message}`);
  }
});

/**
 * Get current screen information
 */
router.get('/screen', async (req, res) => {
  try {
    // Get system screen dimensions
    const { stdout } = await execAsync('xdpyinfo | grep dimensions');
    const match = stdout.match(/(\d+)x(\d+)/);
    
    if (!match) {
      return errorResponse(res, 'Could not determine screen dimensions');
    }
    
    const systemWidth = parseInt(match[1]);
    const systemHeight = parseInt(match[2]);
    
    // Try to get actual viewport size from active browser page
    let viewportWidth = systemWidth;
    let viewportHeight = systemHeight;
    
    try {
      const { getAllSessions } = await import('../services/sessionManager.mjs');
      const sessions = getAllSessions();
      
      if (sessions.size > 0) {
        // Get first active session's viewport
        const firstSession = Array.from(sessions.values())[0];
        if (firstSession && firstSession.page) {
          const viewport = await firstSession.page.viewport();
          if (viewport) {
            viewportWidth = viewport.width;
            viewportHeight = viewport.height;
          } else {
            // If no viewport set (null), get actual page dimensions
            const dimensions = await firstSession.page.evaluate(() => ({
              width: window.innerWidth,
              height: window.innerHeight
            }));
            viewportWidth = dimensions.width;
            viewportHeight = dimensions.height;
          }
        }
      }
    } catch (error) {
      console.log('Could not get browser viewport, using system dimensions');
    }
    
    successResponse(res, {
      system: {
        width: systemWidth,
        height: systemHeight
      },
      viewport: {
        width: viewportWidth,
        height: viewportHeight
      }
    });
  } catch (error) {
    console.error('Error getting screen info:', error);
    errorResponse(res, `Failed to get screen info: ${error.message}`);
  }
});

// Move system mouse - POST /system/mouse/move
router.post('/mouse/move', asyncHandler(async (req, res) => {
  const { x, y } = req.body;
  
  if (x === undefined || y === undefined) {
    return errorResponse(res, 'x and y coordinates are required', 400);
  }
  
  try {
    await execAsync(`DISPLAY=:99 xdotool mousemove ${x} ${y}`);
    return res.json({
      success: true,
      message: `System mouse moved to (${x}, ${y})`
    });
  } catch (error) {
    return errorResponse(res, `Failed to move mouse: ${error.message}`, 500);
  }
}));

// Click system mouse - POST /system/mouse/click
router.post('/mouse/click', asyncHandler(async (req, res) => {
  const { x, y, button = 1, clicks = 1 } = req.body;
  
  try {
    let command = `DISPLAY=:99 xdotool`;
    
    // Move to coordinates if provided
    if (x !== undefined && y !== undefined) {
      command += ` mousemove ${x} ${y}`;
    }
    
    // Add click command
    if (clicks === 1) {
      command += ` click ${button}`;
    } else {
      // Multiple clicks
      for (let i = 0; i < clicks; i++) {
        command += ` click ${button}`;
        if (i < clicks - 1) command += ' sleep 0.1';
      }
    }
    
    await execAsync(command);
    
    const position = x !== undefined && y !== undefined ? ` at (${x}, ${y})` : '';
    return res.json({
      success: true,
      message: `System mouse clicked${position} (button ${button}, ${clicks} times)`
    });
  } catch (error) {
    return errorResponse(res, `Failed to click mouse: ${error.message}`, 500);
  }
}));

// Mouse drag - POST /system/mouse/drag
router.post('/mouse/drag', asyncHandler(async (req, res) => {
  const { fromX, fromY, toX, toY, button = 1 } = req.body;
  
  if (fromX === undefined || fromY === undefined || toX === undefined || toY === undefined) {
    return errorResponse(res, 'fromX, fromY, toX, toY coordinates are required', 400);
  }
  
  try {
    await execAsync(`DISPLAY=:99 xdotool mousemove ${fromX} ${fromY} mousedown ${button} mousemove ${toX} ${toY} mouseup ${button}`);
    return res.json({
      success: true,
      message: `System mouse dragged from (${fromX}, ${fromY}) to (${toX}, ${toY})`
    });
  } catch (error) {
    return errorResponse(res, `Failed to drag mouse: ${error.message}`, 500);
  }
}));

// Mouse scroll - POST /system/mouse/scroll
router.post('/mouse/scroll', asyncHandler(async (req, res) => {
  const { x, y, direction = 'up', amount = 1 } = req.body;
  
  try {
    let command = `DISPLAY=:99 xdotool`;
    
    // Move to coordinates if provided
    if (x !== undefined && y !== undefined) {
      command += ` mousemove ${x} ${y}`;
    }
    
    // Scroll direction: up = button 4, down = button 5
    const scrollButton = direction === 'up' ? 4 : 5;
    
    // Add scroll commands
    for (let i = 0; i < amount; i++) {
      command += ` click ${scrollButton}`;
      if (i < amount - 1) command += ' sleep 0.1';
    }
    
    await execAsync(command);
    
    const position = x !== undefined && y !== undefined ? ` at (${x}, ${y})` : '';
    return res.json({
      success: true,
      message: `System scrolled ${direction}${position} (${amount} times)`
    });
  } catch (error) {
    return errorResponse(res, `Failed to scroll: ${error.message}`, 500);
  }
}));

// Type text - POST /system/keyboard/type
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
      message: `Typed: "${text}"`
    });
  } catch (error) {
    return errorResponse(res, `Failed to type text: ${error.message}`, 500);
  }
}));

// Press key combination - POST /system/keyboard/key
router.post('/keyboard/key', asyncHandler(async (req, res) => {
  const { keys, repeat = 1 } = req.body;
  
  if (!keys) {
    return errorResponse(res, 'keys is required', 400);
  }
  
  try {
    // Handle key combinations (e.g., "ctrl+c", "alt+Tab", or single keys like "Return")
    const keyString = Array.isArray(keys) ? keys.join('+') : keys;
    
    let command = `DISPLAY=:99 xdotool`;
    for (let i = 0; i < repeat; i++) {
      command += ` key ${keyString}`;
      if (i < repeat - 1) command += ' sleep 0.1';
    }
    
    await execAsync(command);
    
    return res.json({
      success: true,
      message: `Pressed keys: ${keyString} (${repeat} times)`
    });
  } catch (error) {
    return errorResponse(res, `Failed to press keys: ${error.message}`, 500);
  }
}));

// Get current mouse position - GET /system/mouse/position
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
      position
    });
  } catch (error) {
    return errorResponse(res, `Failed to get mouse position: ${error.message}`, 500);
  }
}));

// Get screen information - GET /system/screen/info
router.get('/screen/info', asyncHandler(async (req, res) => {
  try {
    const { stdout } = await execAsync(`DISPLAY=:99 xdpyinfo | grep dimensions`);
    const match = stdout.match(/dimensions:\s+(\d+)x(\d+)/);
    
    if (match) {
      return res.json({
        success: true,
        screen: {
          width: parseInt(match[1]),
          height: parseInt(match[2])
        }
      });
    } else {
      throw new Error('Could not parse screen dimensions');
    }
  } catch (error) {
    return errorResponse(res, `Failed to get screen info: ${error.message}`, 500);
  }
}));

export default router;