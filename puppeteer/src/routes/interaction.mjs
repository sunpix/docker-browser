/**
 * Interaction Routes & Controllers
 * Handles user interactions like clicking and screenshots using sessions
 */

import { Router } from 'express';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';
import { executeInSession } from '../services/sessionManager.mjs';

const router = Router();

/**
 * Create visual click indicator
 */
const createClickIndicator = async (page, x, y, color) => {
  await page.evaluate((clickX, clickY, dotColor) => {
    // Add fade animation if not already present
    if (!document.getElementById('click-fade-styles')) {
      const style = document.createElement('style');
      style.id = 'click-fade-styles';
      style.textContent = `
        @keyframes clickFade {
          0% { opacity: 1; }
          100% { opacity: 0; }
        }
      `;
      document.head.appendChild(style);
    }
    
    // Create simple dot
    const dot = document.createElement('div');
    dot.style.cssText = `
      position: fixed;
      left: ${clickX}px;
      top: ${clickY}px;
      width: 4px;
      height: 4px;
      background-color: ${dotColor};
      pointer-events: none;
      z-index: 2147483647;
      transform: translate(-50%, -50%);
      animation: clickFade 0.5s ease-out;
    `;
    
    document.body.appendChild(dot);
    
    // Remove dot after animation
    setTimeout(() => {
      dot.remove();
    }, 500);
  }, x, y, color);
};

/**
 * Create element overlay highlight
 */
const createElementOverlay = async (page, selector) => {
  await page.evaluate((sel) => {
    const element = document.querySelector(sel);
    if (element) {
      const rect = element.getBoundingClientRect();
      
      // Create overlay for element highlighting
      const overlay = document.createElement('div');
      overlay.style.cssText = `
        position: fixed;
        left: ${rect.left}px;
        top: ${rect.top}px;
        width: ${rect.width}px;
        height: ${rect.height}px;
        background-color: rgba(0, 0, 255, 0.2);
        pointer-events: none;
        z-index: 2147483646;
      `;
      document.body.appendChild(overlay);
      
      // Remove overlay after delay
      setTimeout(() => {
        overlay.remove();
      }, 500);
    }
  }, selector);
};

// Click at viewport coordinates - POST /viewport
router.post('/viewport', asyncHandler(async (req, res) => {
  const { x, y, sessionId } = req.body;
  
  if (x === undefined || y === undefined) {
    return errorResponse(res, 'x and y coordinates are required', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    // Remove target="_blank" from element at coordinates before clicking
    await session.page.evaluate((clickX, clickY) => {
      const element = document.elementFromPoint(clickX, clickY);
      if (element) {
        // Remove target="_blank" if it's a link
        if (element.tagName === 'A' && element.target === '_blank') {
          element.removeAttribute('target');
        }
        
        // Check if element is inside a link with target="_blank"
        const parentLink = element.closest('a[target="_blank"]');
        if (parentLink) {
          parentLink.removeAttribute('target');
        }
      }
    }, x, y);
    
    // Show visual indicator
    await createClickIndicator(session.page, x, y, 'red');
    
    // Wait for visual feedback
    await new Promise(resolve => setTimeout(resolve, 100));
    
    // Perform click
    await session.page.mouse.click(x, y);
    
    return {
      message: `Clicked at coordinates (${x}, ${y})`
    };
  });
  
  return successResponse(res, result);
}));

// Click at screen coordinates (alias for /system/mouse/click) - POST /screen
router.post('/screen', asyncHandler(async (req, res) => {
  const { x, y, button = 1, clicks = 1 } = req.body;
  
  // Import exec utilities  
  const { exec } = await import('child_process');
  const { promisify } = await import('util');
  const execAsync = promisify(exec);
  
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
    return successResponse(res, {
      message: `System mouse clicked${position} (button ${button}, ${clicks} times)`
    });
  } catch (error) {
    return errorResponse(res, `Failed to click mouse: ${error.message}`, 500);
  }
}));

// Click on element by selector - POST /element
router.post('/element', asyncHandler(async (req, res) => {
  const { selector, sessionId } = req.body;
  
  if (!selector) {
    return errorResponse(res, 'selector is required', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    await session.page.waitForSelector(selector, { timeout: 5000 });
    
    // Get element center coordinates for visual indicator and prevent new tabs
    const elementInfo = await session.page.evaluate((sel) => {
      const element = document.querySelector(sel);
      if (element) {
        const rect = element.getBoundingClientRect();
        
        // Remove target="_blank" if it's a link
        if (element.tagName === 'A' && element.target === '_blank') {
          element.removeAttribute('target');
        }
        
        // Check if element is inside a link with target="_blank"
        const parentLink = element.closest('a[target="_blank"]');
        if (parentLink) {
          parentLink.removeAttribute('target');
        }
        
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2
        };
      }
      return null;
    }, selector);
    
    if (elementInfo) {
      // Show visual indicators
      await createClickIndicator(session.page, elementInfo.x, elementInfo.y, 'blue');
      await createElementOverlay(session.page, selector);
    }
    
    // Wait for visual feedback
    await new Promise(resolve => setTimeout(resolve, 100));
    
    // Perform click
    await session.page.click(selector);
    
    return {
      message: `Clicked element: ${selector}`
    };
  });
  
  return successResponse(res, result);
}));

// Take screenshot - POST /screenshot
router.post('/screenshot', asyncHandler(async (req, res) => {
  const { fullPage = false, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    const screenshot = await session.page.screenshot({ 
      encoding: 'base64',
      fullPage
    });
    
    return {
      screenshot: `data:image/png;base64,${screenshot}`
    };
  });
  
  return successResponse(res, result);
}));

// Toggle element overlay - POST /overlay
router.post('/overlay', asyncHandler(async (req, res) => {
  const { show = true, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    // Update session overlay state
    session.setOverlayState(show);
    
    // Force cleanup any existing overlays first to prevent stale state
    if (show) {
      await session.page.evaluate(() => {
        // Remove any existing overlays from previous page state
        const existingContainers = document.querySelectorAll('#browser-api-overlay-container');
        existingContainers.forEach(container => container.remove());
        
        // Remove all data-label attributes from all elements
        document.querySelectorAll('[data-label]').forEach(el => {
          el.removeAttribute('data-label');
        });
        
        // Also remove any orphaned overlay elements
        document.querySelectorAll('[id*="overlay"], [class*="overlay"]').forEach(el => {
          if (el.style.position === 'absolute' && el.style.zIndex === '2147483647') {
            el.remove();
          }
        });
      });
    }
    
    // Wait for page to be stable before creating overlay
    await new Promise(resolve => setTimeout(resolve, 300));
    
    // Ensure DOM is ready and force cleanup of any stale overlays
    await session.page.evaluate(() => {
      // Wait for DOM to be ready if it's not already
      if (document.readyState !== 'complete') {
        return new Promise(resolve => {
          window.addEventListener('load', resolve, { once: true });
        });
      }
      return Promise.resolve();
    });
    
    // Force cleanup of any existing overlays from previous page state
    await session.page.evaluate(() => {
      // Remove any existing overlays first to prevent stale overlays
      const existingContainers = document.querySelectorAll('#browser-api-overlay-container');
      existingContainers.forEach(container => container.remove());
      
      // Remove all data-label attributes from all elements
      document.querySelectorAll('[data-label]').forEach(el => {
        el.removeAttribute('data-label');
      });
      
      // Also remove any orphaned overlay elements
      document.querySelectorAll('[id*="overlay"], [class*="overlay"]').forEach(el => {
        if (el.style.position === 'absolute' && el.style.zIndex === '2147483647') {
          el.remove();
        }
      });
    });
    
    const overlayResult = await session.page.evaluate((showOverlay) => {
    const OVERLAY_ID = 'browser-api-element-overlay';
    const OVERLAY_CONTAINER_ID = 'browser-api-overlay-container';
    
    // Remove existing overlay if it exists
    const existingContainer = document.getElementById(OVERLAY_CONTAINER_ID);
    if (existingContainer) {
      existingContainer.remove();
    }
    
    // Remove data-label attributes from all elements
    document.querySelectorAll('[data-label]').forEach(el => {
      el.removeAttribute('data-label');
    });
    
    if (!showOverlay) {
      return { message: 'Overlay hidden', elementsLabeled: 0 };
    }
    
    // Create overlay container
    const overlayContainer = document.createElement('div');
    overlayContainer.id = OVERLAY_CONTAINER_ID;
    overlayContainer.style.cssText = `
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: ${Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)}px;
      pointer-events: none;
      z-index: 2147483647;
    `;
    
    // Define selectors for interactive elements
    const clickableSelectors = [
      'a[href]', 'button', '[onclick]', '[role="button"]', 
      'summary', 'label[for]', '[tabindex]:not([tabindex="-1"])'
    ];
    
    const formSelectors = [
      'input', 'textarea', 'select', '[contenteditable="true"]',
      '[role="textbox"]', '[role="combobox"]', '[role="listbox"]'
    ];
    
    let labelCounter = 1;
    const processedElements = new Set();
    
    // Helper function to create overlay for element
    const createOverlay = (element, color, type) => {
      // Skip if element is not visible
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      
      // Skip if already processed
      if (processedElements.has(element)) return null;
      processedElements.add(element);
      
      const currentLabel = labelCounter++;
      
      // Add data-label to the element
      element.setAttribute('data-label', currentLabel.toString());
      
      // Calculate absolute position (viewport position + scroll offset)
      const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
      const scrollLeft = window.pageXOffset || document.documentElement.scrollLeft;
      
      // Create overlay div
      const overlay = document.createElement('div');
      overlay.style.cssText = `
        position: absolute;
        left: ${rect.left + scrollLeft}px;
        top: ${rect.top + scrollTop}px;
        width: ${rect.width}px;
        height: ${rect.height}px;
        border: 2px solid ${color};
        pointer-events: none;
        box-sizing: border-box;
      `;
      
      // Create label
      const label = document.createElement('div');
      label.textContent = currentLabel.toString();
      label.style.cssText = `
        position: absolute;
        top: -2px;
        left: -2px;
        background-color: ${color};
        color: white;
        font-size: 12px;
        font-family: Arial, sans-serif;
        font-weight: bold;
        padding: 2px 6px;
        line-height: 1;
        min-width: 16px;
        text-align: center;
        border-radius: 0 0 4px 0;
      `;
      
      overlay.appendChild(label);
      return { overlay, label: currentLabel };
    };
    
    const results = [];
    
    // Process clickable elements (red)
    clickableSelectors.forEach(selector => {
      document.querySelectorAll(selector).forEach(element => {
        const result = createOverlay(element, '#ff0000', 'clickable');
        if (result) {
          overlayContainer.appendChild(result.overlay);
          results.push({ element: selector, label: result.label, type: 'clickable' });
        }
      });
    });
    
    // Process form elements (blue)
    formSelectors.forEach(selector => {
      document.querySelectorAll(selector).forEach(element => {
        const result = createOverlay(element, '#0066ff', 'form');
        if (result) {
          overlayContainer.appendChild(result.overlay);
          results.push({ element: selector, label: result.label, type: 'form' });
        }
      });
    });
    
    // Add container to page
    document.body.appendChild(overlayContainer);
    
    return { 
      message: 'Overlay shown', 
      elementsLabeled: results.length,
      elements: results.slice(0, 50) // Limit response size
    };
  }, show);
  
    return overlayResult;
  });
  
  return successResponse(res, result);
}));

// Click element by URL (or partial URL) - POST /link
router.post('/link', asyncHandler(async (req, res) => {
  const { url, sessionId } = req.body;
  
  if (!url) {
    return errorResponse(res, 'url is required', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    // Find clickable elements that contain the URL (or partial URL)
    const elementInfo = await session.page.evaluate((searchUrl) => {
      // Find all clickable elements with href attributes or click handlers
      const clickableElements = document.querySelectorAll('a[href], [onclick], [role="button"], button');
      
      for (const element of clickableElements) {
        // Check href attribute
        if (element.href && element.href.includes(searchUrl)) {
          const rect = element.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            return {
              element: element,
              href: element.href,
              text: element.textContent?.trim() || '',
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
              selector: element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + (element.className ? '.' + element.className.split(' ').join('.') : '')
            };
          }
        }
        
        // Check if element text contains the URL
        if (element.textContent && element.textContent.includes(searchUrl)) {
          const rect = element.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            return {
              element: element,
              href: element.href || null,
              text: element.textContent?.trim() || '',
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
              selector: element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + (element.className ? '.' + element.className.split(' ').join('.') : '')
            };
          }
        }
      }
      
      return null;
    }, url);
    
    if (!elementInfo) {
      throw new Error(`No clickable element found containing URL: ${url}`);
    }
    
    // Remove target="_blank" if it's a link to prevent new tabs
    await session.page.evaluate((info) => {
      const element = info.element;
      if (element && element.tagName === 'A' && element.target === '_blank') {
        element.removeAttribute('target');
      }
      
      // Check if element is inside a link with target="_blank"
      const parentLink = element.closest('a[target="_blank"]');
      if (parentLink) {
        parentLink.removeAttribute('target');
      }
    }, elementInfo);
    
    // Show visual indicators
    await createClickIndicator(session.page, elementInfo.x, elementInfo.y, 'orange');
    
    // Wait for visual feedback
    await new Promise(resolve => setTimeout(resolve, 100));
    
    // Try to click the element using its selector first, fallback to coordinates
    try {
      await session.page.click(elementInfo.selector);
    } catch {
      // If selector click fails, use coordinates
      await session.page.mouse.click(elementInfo.x, elementInfo.y);
    }
    
    return {
      message: `Clicked link containing URL: ${url}`,
      elementText: elementInfo.text,
      elementHref: elementInfo.href,
      coordinates: { x: elementInfo.x, y: elementInfo.y }
    };
  });
  
  return successResponse(res, result);
}));

// Click element by overlay number - POST /click-overlay
router.post('/click-overlay', asyncHandler(async (req, res) => {
  const { number, sessionId } = req.body;
  
  if (!number) {
    return errorResponse(res, 'number is required', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    // Find element with the data-label attribute matching the number
    const selector = `[data-label="${number}"]`;
    
    try {
      await session.page.waitForSelector(selector, { timeout: 5000 });
      
      // Get element center coordinates for visual indicator and prevent new tabs
      const elementCenter = await session.page.evaluate((sel) => {
        const element = document.querySelector(sel);
        if (element) {
          const rect = element.getBoundingClientRect();
          
          // Remove target="_blank" if it's a link
          if (element.tagName === 'A' && element.target === '_blank') {
            element.removeAttribute('target');
          }
          
          // Check if element is inside a link with target="_blank"
          const parentLink = element.closest('a[target="_blank"]');
          if (parentLink) {
            parentLink.removeAttribute('target');
          }
          
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2
          };
        }
        return null;
      }, selector);
      
      if (elementCenter) {
        // Show visual indicators
        await createClickIndicator(session.page, elementCenter.x, elementCenter.y, 'green');
        await createElementOverlay(session.page, selector);
      }
      
      // Wait for visual feedback
      await new Promise(resolve => setTimeout(resolve, 100));
      
      // Perform click
      await session.page.click(selector);
      
      return {
        message: `Clicked overlay element ${number}`
      };
    } catch (error) {
      throw new Error(`Failed to click overlay element ${number}: ${error.message}`);
    }
  });
  
  return successResponse(res, result);
}));

// Press key combination (alias for /system/keyboard/key) - POST /key
router.post('/key', asyncHandler(async (req, res) => {
  const { keys, repeat = 1, sessionId } = req.body;
  
  if (!keys) {
    return errorResponse(res, 'keys is required', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    // Import exec utilities  
    const { exec } = await import('child_process');
    const { promisify } = await import('util');
    const execAsync = promisify(exec);
    
    try {
      // Handle key combinations (e.g., "ctrl+c", "alt+Tab", or single keys like "Return")
      const keyString = Array.isArray(keys) ? keys.join('+') : keys;
      
      let command = `DISPLAY=:99 xdotool`;
      for (let i = 0; i < repeat; i++) {
        command += ` key ${keyString}`;
        if (i < repeat - 1) command += ' sleep 0.1';
      }
      
      await execAsync(command);
      
      return {
        message: `Pressed keys: ${keyString} (${repeat} times)`,
        keys: keyString,
        repeat: repeat
      };
    } catch (error) {
      throw new Error(`Failed to press keys: ${error.message}`);
    }
  });
  
  return successResponse(res, result);
}));

// Type text with optional emulated typing - POST /type
router.post('/type', asyncHandler(async (req, res) => {
  const { text, emulate = true, minDelay = 30, maxDelay = 100, sessionId } = req.body;
  
  if (!text) {
    return errorResponse(res, 'text is required', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    // Import exec utilities  
    const { exec } = await import('child_process');
    const { promisify } = await import('util');
    const execAsync = promisify(exec);
    
    try {
      if (emulate) {
        // Emulated typing with random delays between characters
        for (const char of text) {
          // Escape special characters for shell
          const escapedChar = char.replace(/'/g, "'\"'\"'");
          await execAsync(`DISPLAY=:99 xdotool type '${escapedChar}'`);
          
          // Add random delay between characters for human-like typing
          const delay = Math.floor(Math.random() * (maxDelay - minDelay + 1)) + minDelay;
          await new Promise(resolve => setTimeout(resolve, delay));
        }
        
        return {
          message: `Typed with emulation: "${text}"`,
          charactersTyped: text.length,
          emulated: true,
          delayRange: `${minDelay}-${maxDelay}ms`
        };
      } else {
        // Fast typing - send all text at once
        const escapedText = text.replace(/'/g, "'\"'\"'");
        await execAsync(`DISPLAY=:99 xdotool type '${escapedText}'`);
        
        return {
          message: `Typed instantly: "${text}"`,
          charactersTyped: text.length,
          emulated: false
        };
      }
    } catch (error) {
      throw new Error(`Failed to type text: ${error.message}`);
    }
  });
  
  return successResponse(res, result);
}));

export default router;