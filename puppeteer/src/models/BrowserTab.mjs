/**
 * BrowserTab Model
 * Represents a browser tab session with lifecycle management
 */

export class BrowserTab {
  constructor(id, page, inactivityTimeout = 5 * 60 * 1000) {
    this.id = id;
    this.page = page;
    this.lastActivity = Date.now();
    this.activityTimer = null;
    this.inactivityTimeout = inactivityTimeout;
    this.overlayEnabled = false; // Track overlay state
    this.setupPageListeners();
    this.resetActivityTimer();
  }

  /**
   * Reset the inactivity timer
   */
  resetActivityTimer() {
    if (this.activityTimer) {
      clearTimeout(this.activityTimer);
    }
    this.lastActivity = Date.now();
    this.activityTimer = setTimeout(() => {
      this.cleanup();
    }, this.inactivityTimeout);
  }

  /**
   * Check if the tab's page is still healthy/attached
   */
  async isPageHealthy() {
    try {
      if (!this.page || this.page.isClosed()) {
        return false;
      }
      
      // Try to get the page's URL to test if it's still attached
      await this.page.url();
      return true;
    } catch (error) {
      console.log(`Tab ${this.id} page is detached:`, error.message);
      return false;
    }
  }

  /**
   * Clean up the session
   */
  async cleanup() {
    try {
      if (this.activityTimer) {
        clearTimeout(this.activityTimer);
      }
      if (this.page && !this.page.isClosed()) {
        await this.page.close();
      }
      console.log(`Session ${this.id} cleaned up`);
    } catch (error) {
      console.error(`Error cleaning up session ${this.id}:`, error);
    }
  }

  /**
   * Set up page event listeners for overlay persistence
   */
  setupPageListeners() {
    if (!this.page) return;
    
    // Listen for page navigation/reload events
    this.page.on('load', async () => {
      if (this.overlayEnabled) {
        // Wait a moment for DOM to be ready
        await new Promise(resolve => setTimeout(resolve, 500));
        // Restore overlay after page loads
        await this.restoreOverlay();
      }
    });
    
    this.page.on('framenavigated', async (frame) => {
      // Only refresh overlay for main frame navigations
      if (frame === this.page.mainFrame() && this.overlayEnabled) {
        // Wait a moment for DOM to be ready
        await new Promise(resolve => setTimeout(resolve, 500));
        // Restore overlay after navigation
        await this.restoreOverlay();
      }
    });
    
    // Listen for DOM content loaded to refresh overlay
    this.page.on('domcontentloaded', async () => {
      if (this.overlayEnabled) {
        // Small delay to ensure DOM is stable
        await new Promise(resolve => setTimeout(resolve, 300));
        await this.restoreOverlay();
      }
    });

    // Set up scroll listener for overlay repositioning
    this.page.on('load', async () => {
      if (this.overlayEnabled) {
        await this.setupScrollListener();
      }
    });
  }

  /**
   * Set up scroll listener to reposition overlays
   */
  async setupScrollListener() {
    if (!this.page) return;
    
    try {
      await this.page.evaluate(() => {
        // Remove existing scroll listener if any
        if (window.overlayScrollHandler) {
          window.removeEventListener('scroll', window.overlayScrollHandler);
        }
        
        // Create new scroll handler
        window.overlayScrollHandler = () => {
          const container = document.getElementById('browser-api-overlay-container');
          if (!container) return;
          
          // Update overlay positions on scroll
          const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
          const scrollLeft = window.pageXOffset || document.documentElement.scrollLeft;
          
          // Recreate overlays with updated positions
          const elements = document.querySelectorAll('[data-label]');
          elements.forEach((element, index) => {
            const rect = element.getBoundingClientRect();
            const overlayDivs = container.children;
            
            if (overlayDivs[index]) {
              const overlay = overlayDivs[index];
              overlay.style.left = `${rect.left + scrollLeft}px`;
              overlay.style.top = `${rect.top + scrollTop}px`;
            }
          });
        };
        
        // Add scroll listener
        window.addEventListener('scroll', window.overlayScrollHandler, { passive: true });
      });
    } catch (error) {
      console.error(`Error setting up scroll listener for tab ${this.id}:`, error);
    }
  }

  /**
   * Restore overlay on the page
   */
  async restoreOverlay() {
    if (!this.overlayEnabled || !this.page) return;
    
    try {
      await this.page.evaluate(() => {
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
        
        // Process clickable elements (red)
        clickableSelectors.forEach(selector => {
          document.querySelectorAll(selector).forEach(element => {
            const result = createOverlay(element, '#ff0000', 'clickable');
            if (result) {
              overlayContainer.appendChild(result.overlay);
            }
          });
        });
        
        // Process form elements (blue)
        formSelectors.forEach(selector => {
          document.querySelectorAll(selector).forEach(element => {
            const result = createOverlay(element, '#0066ff', 'form');
            if (result) {
              overlayContainer.appendChild(result.overlay);
            }
          });
        });
        
        // Add container to page
        document.body.appendChild(overlayContainer);
      });
      
      // Set up scroll listener after restoring overlay
      await this.setupScrollListener();
    } catch (error) {
      console.error(`Error restoring overlay for tab ${this.id}:`, error);
    }
  }

  /**
   * Set overlay state
   */
  setOverlayState(enabled) {
    this.overlayEnabled = enabled;
  }

  /**
   * Get overlay state
   */
  isOverlayEnabled() {
    return this.overlayEnabled;
  }

  /**
   * Get session info for API responses
   */
  getInfo() {
    return {
      id: this.id,
      lastActivity: new Date(this.lastActivity).toISOString(),
      inactive: Date.now() - this.lastActivity,
      overlayEnabled: this.overlayEnabled
    };
  }
}