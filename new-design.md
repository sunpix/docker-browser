Full Multi-Browser API Design

Multi-Browser API - Summary

  Core Change

  From: Single browser with sessions (tabs)To: Multiple named browsers, each with tabs

  Key Concepts

  - Browser = Isolated instance (own cookies, storage, extensions)
  - Tab = Tab within a browser (shares cookies with other tabs in same browser)
  - User names browsers (e.g., "shopping", "banking", "dev")

  Most Important Endpoints

  Browser Management

  POST   /browsers                     Create browser with name
  DELETE /browsers/:browserId          Delete browser
  GET    /browsers                     List all browsers

  All Operations Scoped to Browser

  POST /browsers/:browserId/navigate
  POST /browsers/:browserId/click/viewport
  POST /browsers/:browserId/type
  POST /browsers/:browserId/screenshot
  POST /browsers/:browserId/get/html

  Browser vs System Operations

  - Browser operations (/browsers/shopping/type) - Puppeteer, can run in parallel
  - System operations (/system/keyboard/type) - xdotool, one at a time

  Example Usage

  # Create named browsers
  POST /browsers { "name": "shopping" }
  POST /browsers { "name": "banking" }

  # Use them independently (parallel possible)
  POST /browsers/shopping/navigate { "url": "amazon.com" }
  POST /browsers/banking/navigate { "url": "bank.com" }

  # Each has isolated cookies/storage

  Key benefit: True isolation between browsers, parallel operations, intuitive naming.
  
  Core Concepts

  - Browser = A browser instance with its own userDataDir (cookies, storage, extensions)
  - Tab = A tab within a browser (shares cookies with other tabs in same browser)
  - Browser names are user-defined (e.g., "shopping", "banking", "dev")

  Browser Management

  Create Browser

  POST /browsers
  {
    "name": "shopping",                    // Required: user-defined name (becomes browserId)
    "config": {                           // Optional: browser configuration
      "headless": false,
      "viewport": { "width": 1920, "height": 1080 },
      "extensions": ["adblock", "1password"],
      "userAgent": "custom-user-agent",
      "timezone": "America/New_York",
      "proxy": "http://proxy.example.com:8080",
      "userDataDir": "/custom/path"      // Optional: defaults to /home/user/.config/chromium/{name}
    }
  }

  Response:
  {
    "browserId": "shopping",              // Same as name
    "userDataDir": "/home/user/.config/chromium/shopping",
    "status": "running",
    "config": { ... },
    "created": "2024-01-20T10:00:00Z"
  }

  List Browsers

  GET /browsers

  Response:
  {
    "browsers": [
      {
        "browserId": "shopping",
        "status": "running",
        "tabs": 3,
        "memory": "450MB",
        "uptime": "2h 15m",
        "userDataDir": "/home/user/.config/chromium/shopping"
      },
      {
        "browserId": "banking",
        "status": "running",
        "tabs": 1,
        "memory": "320MB",
        "uptime": "15m",
        "userDataDir": "/home/user/.config/chromium/banking"
      }
    ]
  }

  Get Browser Details

  GET /browsers/:browserId

  Response:
  {
    "browserId": "shopping",
    "status": "running",
    "userDataDir": "/home/user/.config/chromium/shopping",
    "config": { ... },
    "tabs": [
      { "tabId": "tab_123", "url": "https://amazon.com", "title": "Amazon" },
      { "tabId": "tab_456", "url": "https://ebay.com", "title": "eBay" }
    ],
    "memory": "450MB",
    "created": "2024-01-20T10:00:00Z"
  }

  Delete Browser

  DELETE /browsers/:browserId
  {
    "keepUserData": false    // Optional: preserve userDataDir on disk (default: false)
  }

  Response:
  {
    "message": "Browser 'shopping' terminated",
    "userDataDeleted": true
  }

  Restart Browser

  POST /browsers/:browserId/restart

  Response:
  {
    "browserId": "shopping",
    "status": "running",
    "message": "Browser restarted successfully"
  }

  Clear Browser Data

  POST /browsers/:browserId/clear
  {
    "cookies": true,          // Optional: default true
    "cache": true,           // Optional: default true
    "localStorage": true,    // Optional: default true
    "history": false         // Optional: default false
  }

  Tab Management

  Create Tab

  POST /browsers/:browserId/tabs
  {
    "tabId": "checkout",          // Optional: user-defined ID, auto-generated if not provided
    "url": "https://example.com"  // Optional: initial URL
  }

  Response:
  {
    "tabId": "checkout",
    "browserId": "shopping",
    "url": "https://example.com",
    "index": 2,
    "created": "2024-01-20T10:00:00Z"
  }

  List Tabs

  GET /browsers/:browserId/tabs

  Response:
  {
    "tabs": [
      {
        "tabId": "tab_123",
        "url": "https://amazon.com/cart",
        "title": "Shopping Cart - Amazon",
        "index": 0,
        "active": true
      },
      {
        "tabId": "checkout",
        "url": "https://amazon.com/checkout",
        "title": "Checkout - Amazon",
        "index": 1,
        "active": false
      }
    ]
  }

  Get Tab Details

  GET /browsers/:browserId/tabs/:tabId

  Response:
  {
    "tabId": "checkout",
    "browserId": "shopping",
    "url": "https://amazon.com/checkout",
    "title": "Checkout - Amazon",
    "index": 1,
    "active": false,
    "created": "2024-01-20T10:00:00Z"
  }

  Close Tab

  DELETE /browsers/:browserId/tabs/:tabId

  Response:
  {
    "message": "Tab 'checkout' closed"
  }

  Close All Tabs

  DELETE /browsers/:browserId/tabs

  Response:
  {
    "message": "All tabs closed",
    "count": 3
  }

  Navigation

  POST /browsers/:browserId/navigate
  {
    "url": "https://example.com",
    "tabId": "tab_123",              // Optional: specific tab, uses active tab if not specified
    "waitUntil": "networkidle2"      // Optional: puppeteer wait option
  }

  POST /browsers/:browserId/back
  {
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/forward
  {
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/scroll/down
  {
    "pixels": 500,                   // Optional: default 500
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/scroll/up
  {
    "pixels": 500,                   // Optional: default 500
    "tabId": "tab_123"               // Optional
  }

  Click Interactions

  POST /browsers/:browserId/click/viewport
  {
    "x": 100,
    "y": 200,
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/click/element
  {
    "selector": "#submit-button",
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/click/link
  {
    "text": "Learn More",
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/click/overlay
  {
    "label": "A5",                   // Overlay label
    "tabId": "tab_123"               // Optional
  }

  Input

  POST /browsers/:browserId/type
  {
    "text": "Hello World",
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/key
  {
    "key": "Enter",                  // Or "Escape", "Tab", "Ctrl+A", etc.
    "tabId": "tab_123"               // Optional
  }

  Content Extraction

  POST /browsers/:browserId/get/html
  {
    "selector": ".content",          // Optional: specific element
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/get/markdown
  {
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/get/text
  {
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/get/links
  {
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/get/metadata
  {
    "tabId": "tab_123"               // Optional
  }

  Screenshots & Overlays

  POST /browsers/:browserId/screenshot
  {
    "tabId": "tab_123",              // Optional
    "fullPage": false                // Optional: capture full page
  }

  Response:
  {
    "screenshot": "base64_encoded_image_data"
  }

  POST /browsers/:browserId/overlay
  {
    "tabId": "tab_123"               // Optional
  }

  Response:
  {
    "screenshot": "base64_encoded_image_with_overlays",
    "elements": [
      { "label": "A1", "text": "Submit", "selector": "button#submit" },
      { "label": "A2", "text": "Cancel", "selector": "button#cancel" }
    ]
  }

  Search

  POST /browsers/:browserId/search
  {
    "query": "puppeteer documentation",
    "engine": "google",              // Optional: google, bing, duckduckgo
    "tabId": "tab_123"               // Optional
  }

  GET /browsers/:browserId/search/engines

  Response:
  {
    "engines": ["google", "bing", "duckduckgo", "yahoo", "brave"]
  }

  Browser Status

  GET /browsers/:browserId/status

  Response:
  {
    "browserId": "shopping",
    "status": "running",
    "healthy": true,
    "tabs": 2,
    "activeTabs": 1,
    "memory": "450MB",
    "cpu": "2.5%",
    "uptime": "2h 15m"
  }

  System Controls (Unchanged)

  These remain global and don't need browser context:

  POST /system/screen
  GET  /system/screen
  POST /system/mouse/move
  POST /system/mouse/click
  POST /system/mouse/drag
  POST /system/mouse/scroll
  POST /system/keyboard/type
  POST /system/keyboard/key
  GET  /system/mouse/position
  GET  /system/screen/info

  Global Status

  GET /status

  Response:
  {
    "api": "running",
    "browsers": 3,
    "totalTabs": 7,
    "memory": "1.2GB",
    "uptime": "5h 30m"
  }

  Usage Examples

  Example 1: Simple Automation

  # Create browser for shopping
  POST /browsers
  { "name": "shopping" }

  # Navigate to Amazon
  POST /browsers/shopping/navigate
  { "url": "https://amazon.com" }

  # Search for product
  POST /browsers/shopping/type
  { "text": "laptop" }

  POST /browsers/shopping/key
  { "key": "Enter" }

  # Take screenshot
  POST /browsers/shopping/screenshot

  Example 2: Multiple Isolated Sessions

  # Personal email browser
  POST /browsers { "name": "personal" }
  POST /browsers/personal/navigate { "url": "https://gmail.com" }

  # Work email browser (separate cookies)
  POST /browsers { "name": "work" }
  POST /browsers/work/navigate { "url": "https://outlook.com" }

  # Banking browser (extra secure)
  POST /browsers { "name": "banking", "config": { "extensions": [] } }
  POST /browsers/banking/navigate { "url": "https://bank.com" }

  Example 3: Multiple Tabs in One Browser

  # Create research browser
  POST /browsers { "name": "research" }

  # Tab 1: GitHub
  POST /browsers/research/tabs { "tabId": "github" }
  POST /browsers/research/navigate { "tabId": "github", "url": "https://github.com" }

  # Tab 2: Stack Overflow  
  POST /browsers/research/tabs { "tabId": "stackoverflow" }
  POST /browsers/research/navigate { "tabId": "stackoverflow", "url": "https://stackoverflow.com" }

  # Both tabs share cookies (same browser)

  This design is clean, explicit, and user-friendly with custom browser names instead of generated IDs.




  Updated API Design - Browser vs System Input

  Browser-Level Input (Puppeteer - per browser)

  Browser Type & Key

  POST /browsers/:browserId/type
  {
    "text": "Hello World",
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/key
  {
    "key": "Enter",                  // Or "Escape", "Tab", "Ctrl+A", etc.
    "tabId": "tab_123"               // Optional
  }

  Browser Click (Puppeteer)

  POST /browsers/:browserId/click/viewport
  {
    "x": 100,
    "y": 200,
    "tabId": "tab_123"               // Optional
  }

  POST /browsers/:browserId/click/element
  {
    "selector": "#submit-button",
    "tabId": "tab_123"               // Optional
  }

  System-Level Input (xdotool - global)

  System Type & Key

  POST /system/keyboard/type
  {
    "text": "Hello World"            // Types wherever system focus is
  }

  POST /system/keyboard/key
  {
    "key": "Alt+Tab",                // System-wide shortcuts
    "modifiers": ["ctrl", "shift"]
  }

  System Click

  POST /system/mouse/click
  {
    "x": 500,
    "y": 300,
    "button": 1,                     // 1=left, 2=middle, 3=right
    "clicks": 2                      // Double-click
  }

  POST /system/mouse/move
  {
    "x": 500,
    "y": 300
  }

  Key Differences

  Browser-Level (Puppeteer)

  - Scope: Specific to browser/tab
  - Works: Even if browser not in focus
  - Parallel: Can type in multiple browsers simultaneously
  - Use case: Web automation

  System-Level (xdotool)

  - Scope: Entire system
  - Works: On whatever has focus
  - Sequential: One action at a time
  - Use case: Desktop automation, switching between browsers

  Simultaneous Operations Example

  // These can all run in parallel - different browsers
  POST /browsers/shopping/type { "text": "laptop" }
  POST /browsers/banking/type { "text": "password123" }
  POST /browsers/research/type { "text": "javascript tutorial" }

  // This would type in whichever window has system focus
  POST /system/keyboard/type { "text": "system level text" }

  Complete Click Hierarchy

  Browser Clicks (can be simultaneous across browsers)

  /browsers/:browserId/click/viewport     - Click at browser viewport coordinates
  /browsers/:browserId/click/element      - Click on DOM element by selector
  /browsers/:browserId/click/link         - Click link by text content
  /browsers/:browserId/click/overlay      - Click overlay label from screenshot

  System Click (one at a time, affects focused window)

  /system/mouse/click                     - Click at screen coordinates
  /system/mouse/move                      - Move system cursor
  /system/mouse/drag                      - Drag from point A to B

  Practical Examples

  Example 1: Fill Forms in Multiple Browsers

  # Browser 1: Shopping site
  POST /browsers/shopping/click/element { "selector": "#email" }
  POST /browsers/shopping/type { "text": "user@shop.com" }

  # Browser 2: Banking (simultaneously)
  POST /browsers/banking/click/element { "selector": "#username" }
  POST /browsers/banking/type { "text": "bankuser" }

  # Both happen in parallel, each in their own browser

  Example 2: Switch Between Browsers with System

  # Click on first browser window (bring to front)
  POST /system/mouse/click { "x": 100, "y": 100 }

  # Do browser-specific action
  POST /browsers/shopping/type { "text": "search term" }

  # Alt-Tab to next window
  POST /system/keyboard/key { "key": "Alt+Tab" }

  # Type in whatever browser now has focus
  POST /system/keyboard/type { "text": "different text" }

  Example 3: Coordinate Browser and System

  # Use browser API to navigate
  POST /browsers/dev/navigate { "url": "https://github.com" }

  # Take screenshot for visual reference
  POST /system/screen

  # Click at specific screen coordinate (maybe browser is not maximized)
  POST /system/mouse/click { "x": 800, "y": 400 }

  # Or use browser-specific click (more reliable)
  POST /browsers/dev/click/viewport { "x": 200, "y": 300 }

  This design clearly separates:
  - Browser operations = Puppeteer, per-browser, can be parallel
  - System operations = xdotool, system-wide, sequential

  This allows for both precise browser automation and system-level control when needed.