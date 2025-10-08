# API Refactoring Notes for Multi-Browser Design

## Overview
The API needs to be refactored from a session-based (single browser with tabs) architecture to a multi-browser architecture where each browser is independently managed with its own tabs.

## Key Changes Required

### 1. Browser Management Service
- Create new `BrowserManager` service to handle multiple browser instances
- Each browser gets a unique user-defined name (browserId)
- Each browser has its own `userDataDir` at `/home/user/.config/chromium/{browserId}`
- Browsers can have custom configurations (viewport, extensions, proxy, etc.)

### 2. Route Structure Changes
Current: `/navigate`, `/click/*`, `/get/*`, etc.
New: `/browsers/:browserId/navigate`, `/browsers/:browserId/click/*`, etc.

### 3. New Endpoints to Implement

#### Browser Management
- `POST /browsers` - Create browser with name and config
- `GET /browsers` - List all browsers
- `GET /browsers/:browserId` - Get browser details
- `DELETE /browsers/:browserId` - Delete browser
- `POST /browsers/:browserId/restart` - Restart browser
- `POST /browsers/:browserId/clear` - Clear browser data
- `GET /browsers/:browserId/status` - Get browser status

#### Tab Management (per browser)
- `POST /browsers/:browserId/tabs` - Create tab
- `GET /browsers/:browserId/tabs` - List tabs
- `GET /browsers/:browserId/tabs/:tabId` - Get tab details
- `DELETE /browsers/:browserId/tabs/:tabId` - Close tab
- `DELETE /browsers/:browserId/tabs` - Close all tabs

#### All Other Operations
All existing operations need to be scoped to browser:
- Navigation: `/browsers/:browserId/navigate`, `/browsers/:browserId/back`, etc.
- Clicks: `/browsers/:browserId/click/viewport`, `/browsers/:browserId/click/element`, etc.
- Input: `/browsers/:browserId/type`, `/browsers/:browserId/key`
- Content: `/browsers/:browserId/get/html`, `/browsers/:browserId/get/markdown`, etc.
- Screenshots: `/browsers/:browserId/screenshot`, `/browsers/:browserId/overlay`
- Search: `/browsers/:browserId/search`

### 4. System Operations (Unchanged)
System operations remain global and don't need browser context:
- `/system/screen`
- `/system/mouse/*`
- `/system/keyboard/*`
- `/system/screen/info`

### 5. Data Models

#### Browser Model
```javascript
{
  browserId: String,        // User-defined name
  userDataDir: String,      // Path to browser profile
  config: {
    headless: Boolean,
    viewport: { width, height },
    extensions: Array,
    userAgent: String,
    timezone: String,
    proxy: String
  },
  status: String,           // running, stopped, crashed
  tabs: Array,              // Tab references
  created: Date,
  memory: String,
  cpu: String
}
```

#### Tab Model
```javascript
{
  tabId: String,           // User-defined or auto-generated
  browserId: String,       // Parent browser
  page: Object,            // Puppeteer page reference
  url: String,
  title: String,
  index: Number,
  active: Boolean,
  created: Date
}
```

### 6. Implementation Strategy

1. **Phase 1**: Create browser and tab management services
2. **Phase 2**: Update all routes to use browser scope
3. **Phase 3**: Migrate from session-based to browser-based storage
4. **Phase 4**: Add parallel operation support
5. **Phase 5**: Implement browser isolation (cookies, storage)

### 7. Key Benefits

- **True Isolation**: Each browser has independent cookies/storage
- **Parallel Operations**: Can type/click in multiple browsers simultaneously
- **Intuitive Naming**: Users name browsers (e.g., "shopping", "banking")
- **Better Resource Management**: Can close/restart individual browsers
- **Cleaner API**: Clear separation between browser and system operations

### 8. Testing

All new test files have been created:
- `test-browser-management.sh` - Browser CRUD operations
- `test-tab-management.sh` - Tab operations within browsers
- `test-navigation.sh` - Navigation and history
- `test-interactions.sh` - Clicking and typing
- `test-content-extraction.sh` - Getting content from pages
- `test-system-control.sh` - System-level operations

### 9. Migration Notes

- Remove all session-related code
- Update WebSocket connections to be per-browser
- Ensure cleanup properly removes browser processes
- Add browser crash detection and auto-restart
- Implement proper error handling for invalid browserIds

## Next Steps

1. Start with implementing the BrowserManager service
2. Create basic browser CRUD endpoints
3. Gradually migrate existing endpoints to browser scope
4. Update documentation
5. Test thoroughly with the new test suite