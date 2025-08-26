# Browser API Endpoints

## Session Management
- `GET /sessions`                                List all active sessions
- `GET /sessions/:id`                           Get session details by ID
- `DELETE /sessions/:id`                        Delete specific session
- `DELETE /sessions`                            Clear all sessions

## Browser Control
- `POST /browser/restart`                       Restart browser instance
- `POST /browser/clear-cache`                   Clear browser cache

## Navigation
- `POST /navigate` (url, sessionId?)            Navigate to URL
- `POST /scroll/down` (pixels?, sessionId?)     Scroll down on page
- `POST /scroll/up` (pixels?, sessionId?)       Scroll up on page
- `POST /back` (sessionId?)                     Navigate back in history
- `POST /forward` (sessionId?)                  Navigate forward in history

## Click Interactions
- `POST /click/viewport` (x, y, sessionId?)     Click at viewport coordinates
- `POST /click/screen` (x, y, button?, clicks?) Click at screen coordinates (system mouse)
- `POST /click/element` (selector, sessionId?)  Click element by selector
- `POST /click/link` (text, sessionId?)         Click link by text
- `POST /click/click-overlay` (label, sessionId?) Click overlay element by label

## Content Extraction
- `POST /get/html` (sessionId?, selector?)      Get HTML content
- `POST /get/markdown` (sessionId?)             Get content as markdown
- `POST /get/text` (sessionId?)                 Get text content
- `POST /get/links` (sessionId?)                Get all links
- `POST /get/metadata` (sessionId?)             Get page metadata

## Input & Interaction
- `POST /screenshot` (sessionId?)               Take screenshot
- `POST /overlay` (sessionId?)                  Generate overlay with labels
- `POST /key` (key, sessionId?)                 Press keyboard key
- `POST /type` (text, sessionId?)               Type text

## Search
- `POST /search` (query, engine?, sessionId?)   Perform web search
- `GET /search/engines`                         List available search engines

## System Control
- `POST /system/screen` (x?, y?)                Take system screenshot
- `GET /system/screen`                          Get current screenshot
- `POST /system/mouse/move` (x, y)              Move system mouse
- `POST /system/mouse/click` (x?, y?, button?, clicks?) Click system mouse
- `POST /system/mouse/drag` (startX, startY, endX, endY, button?) Drag system mouse
- `POST /system/mouse/scroll` (direction, amount?) Scroll with system mouse
- `POST /system/keyboard/type` (text)           Type with system keyboard
- `POST /system/keyboard/key` (key, modifiers?) Press system keyboard key
- `GET /system/mouse/position`                  Get current mouse position
- `GET /system/screen/info`                     Get screen information

## Status
- `GET /status`                                 Health check & API status