# Browser Automation MCP Server

A Model Context Protocol (MCP) server that provides browser automation capabilities with automatic session management.

## Features

- **8 Browser Control Tools**: navigate, screenshot, get_markdown, get_html, click, scroll_down, scroll_up, type
- **Automatic Session Management**: Tracks client sessions automatically - no manual session handling required
- **Remote HTTP Access**: Simple HTTP endpoint - just paste the URL into any MCP client
- **Session Persistence**: Each client maintains their own browser context across multiple calls
- **Dual Mode Support**: Run as either stdio (local) or HTTP (remote) server

## Quick Start

### Start the Server

```bash
# From project root
./app.sh start

# Or just the MCP server
cd browser/mcp
npm run start:remote  # For remote HTTP server
npm start             # For local stdio server
```

The remote server will:
1. Automatically create a browser instance named "mcp"
2. Start listening on http://localhost:9942/mcp
3. Track client sessions automatically

### Usage

The remote MCP server is accessible at:
- **MCP Endpoint**: `http://localhost:9942/mcp`
- **Health Check**: `http://localhost:9942/health`

Simply paste `http://localhost:9942/mcp` into any MCP client that supports remote servers.

## Available Tools

### navigate
Navigate to a URL in the browser.
```json
{
  "name": "navigate",
  "arguments": {
    "url": "https://example.com"
  }
}
```

### screenshot
Take a screenshot of the current page.
```json
{
  "name": "screenshot",
  "arguments": {
    "fullPage": false
  }
}
```
Returns: Base64-encoded PNG image

### get_markdown
Get the current page content as markdown.
```json
{
  "name": "get_markdown",
  "arguments": {}
}
```

### get_html
Get the current page HTML.
```json
{
  "name": "get_html",
  "arguments": {}
}
```

### click
Click at specific coordinates on the page.
```json
{
  "name": "click",
  "arguments": {
    "x": 100,
    "y": 200
  }
}
```

### scroll_down
Scroll down on the page.
```json
{
  "name": "scroll_down",
  "arguments": {
    "amount": 300
  }
}
```

### scroll_up
Scroll up on the page.
```json
{
  "name": "scroll_up",
  "arguments": {
    "amount": 300
  }
}
```

### type
Type text into the currently focused element.
```json
{
  "name": "type",
  "arguments": {
    "text": "Hello World"
  }
}
```

## Session Management

The server automatically manages browser sessions for you:

- **Client Identification**: Each client is identified by the `X-Client-ID` header or automatically from IP/User-Agent
- **Session Persistence**: All calls from the same client use the same browser context
- **Auto-Cleanup**: Sessions timeout after 10 minutes of inactivity
- **No Manual Management**: You don't need to pass session IDs or manage tabs manually

### Example Session Flow

```bash
# Client makes first call - session created automatically
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: my-client" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"navigate","arguments":{"url":"https://example.com"}}}'

# Second call from same client - uses same session
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: my-client" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_markdown","arguments":{}}}'

# Check active sessions
curl http://localhost:9942/health
```

## Testing

### Run Test Suite
```bash
./app.sh test
```

### Manual Testing

```bash
# List tools
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Navigate
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: test" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"navigate","arguments":{"url":"https://example.com"}}}'

# Get markdown
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: test" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_markdown","arguments":{}}}'

# Take screenshot
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: test" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"screenshot","arguments":{}}}'

# Scroll down
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: test" \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"scroll_down","arguments":{"amount":500}}}'

# Click
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: test" \
  -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"click","arguments":{"x":100,"y":200}}}'

# Type
curl -X POST http://localhost:9942/mcp \
  -H "Content-Type: application/json" \
  -H "X-Client-ID: test" \
  -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"type","arguments":{"text":"test input"}}}'
```

## Configuration

Environment variables (in `.env`):
- `API_PORT`: Internal API port (default: 3000)
- `MCP_PORT`: MCP server port (default: 4000)
- `API_URL`: External API URL (default: http://localhost:9941)
- `INTERNAL_API_URL`: Internal Docker API URL
- `TAB_INACTIVITY_TIMEOUT`: Session timeout in seconds

Port mappings (docker-compose.yml):
- Host 9941 → Container 3000 (Browser API)
- Host 9942 → Container 4000 (MCP Server)

## Architecture

```
┌─────────────┐
│  MCP Client │
│  (LLM/Tool) │
└──────┬──────┘
       │ HTTP POST
       │ (JSON-RPC 2.0)
       │
┌──────▼────────────────┐
│  MCP Remote Server    │
│  - Session Manager    │
│  - Tool Handlers      │
│  - Client Tracking    │
│  - Auto Browser Init  │
└──────┬────────────────┘
       │ HTTP API
       │
┌──────▼────────────────┐
│  Browser API Server   │
│  - Puppeteer Control  │
│  - Tab Management     │
│  - Browser Instances  │
└───────────────────────┘
```

## File Structure

```
mcp/
├── index.js              # stdio MCP server (for local use)
├── remote.js             # HTTP MCP server (for remote use)
├── src/
│   ├── config.js         # Configuration management
│   ├── helpers.js        # Browser API client
│   └── modes/            # (Legacy) Tool implementations
├── tests/
│   └── test-*.js         # Test suites
├── package.json
└── README.md
```

## Development

### Run in Development Mode
```bash
npm run dev          # stdio mode with auto-reload
npm run dev:remote   # HTTP mode with auto-reload
```

### Local Stdio Mode

For use with Claude Desktop or other MCP clients that support stdio transport:

```bash
npm start
```

Add to Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):
```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": ["/path/to/browser/mcp/index.js"]
    }
  }
}
```

## Prerequisites

The browser automation stack must be running:
```bash
./app.sh start
./app.sh status  # Check status
```

## Notes & Limitations

- The server automatically creates a browser instance named "mcp" on startup
- All clients share the same browser instance but maintain separate session context via the session manager
- Sessions are cleaned up automatically after 10 minutes of inactivity
- Screenshots are returned as base64-encoded PNG images in the MCP response
- Concurrent calls from different clients may interfere with each other (single active tab)

## Troubleshooting

1. **Connection Issues**: Ensure the browser automation stack is running (`./app.sh status`)
2. **Port Conflicts**: Check if ports 9942 (MCP) and 9941 (Browser API) are available
3. **Browser Not Found**: The server auto-creates the "mcp" browser on startup - check logs for errors
4. **Session Errors**: Sessions timeout after 10 minutes. The server will create new sessions automatically
5. **Tab Not Found**: The server uses the active tab - ensure navigation is called before other tools
