# Browser Automation MCP Server

An MCP (Model Context Protocol) server that provides browser automation capabilities to LLMs. This server allows AI models to fetch and interact with web content using a real browser instance.

## Architecture

The MCP server is organized into modular components:

```
mcp/
├── index.js              # stdio MCP server entry point
├── remote.js             # HTTP/SSE MCP server entry point  
├── src/
│   ├── config.js         # Configuration management
│   ├── helpers.js        # Browser API client and utilities
│   └── modes/            # Tool implementations
│       ├── fetch.js      # browser_fetch tool
│       ├── session.js    # (future) Full navigation capabilities
│       └── overlay.js    # (future) Navigation using overlay  
├── tests/
│   └── test-fetch.js     # Test suite for fetch mode
└── package.json
```

## Features

- **Real Browser Fetching**: Uses actual browser instances (via Puppeteer) to load and interact with web pages
- **Multiple Content Formats**: Retrieve content as JSON, Markdown, HTML, links, or metadata
- **Session Management**: Reuse browser sessions for efficient multi-step interactions
- **Dual Mode Support**: Run as either a local Node.js MCP server or a remote HTTP/SSE server

## Installation

```bash
cd mcp
npm install
```

## Usage

### 1. Local Node.js MCP Server (stdio)

For use with Claude Desktop or other MCP clients that support stdio transport:

```bash
npm start
# or
node index.js
```

#### Claude Desktop Configuration

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": ["/path/to/browser.apollo.spring.nl/mcp/index.js"]
    }
  }
}
```

### 2. Remote HTTP/SSE Server

For use over the network or with clients that support SSE transport:

```bash
npm run start:remote
# or
node remote.js
```

This starts an HTTP server on port 3001 (configurable via `MCP_PORT` env var).

#### Endpoints

- **Health Check**: `GET http://localhost:3001/health`
- **MCP SSE**: `GET http://localhost:3001/mcp/sse` (Server-Sent Events endpoint for MCP protocol)

#### Remote Client Configuration

For clients supporting remote MCP servers, use:

```json
{
  "mcpServers": {
    "browser": {
      "url": "http://localhost:3001/mcp/sse",
      "transport": "sse"
    }
  }
}
```

## Available Tools

### `browser_fetch`

Fetches content from a URL using a real browser instance.

**Parameters:**
- `url` (required): The URL to navigate to and fetch content from
- `type` (optional): Format for the content. Options:
  - `json`: Structured data with HTML, text, title, and session info
  - `md`: Markdown representation of the page (default)
  - `html`: Raw HTML content
  - `links`: All links found on the page
  - `metadata`: Page metadata including title and meta tags
- `waitTime` (optional): Additional milliseconds to wait after page load (default: 2000)
- `sessionId` (optional): Reuse an existing browser session

**Example Usage (in Claude):**

```
Use the browser_fetch tool to get the content of https://example.com as markdown
```

```
Use the browser_fetch tool to extract all links from https://example.com with type "links"
```

## Environment Variables

The MCP server reads from the parent `.env` file:

- `API_URL`: URL of the browser automation API (default: `http://localhost:9941`)
- `MCP_PORT`: Port for the remote MCP server (default: `3001`)
- `MCP_URL`: Base URL for the remote MCP server (default: `http://localhost:3001`)

## Prerequisites

1. The browser automation stack must be running:
   ```bash
   ./app.sh start
   ```

2. Ensure the Puppeteer API server is accessible at port 9941 (or configured port)

## Development

### Run with auto-reload:

```bash
# Local stdio server
npm run dev

# Remote HTTP/SSE server
npm run dev:remote
```

### Testing

Run the test suite:

```bash
npm test              # Test fetch functionality
npm run test:config   # Test configuration loading
```

### Adding New Tools

To add a new tool mode:

1. Create a new file in `src/modes/` (e.g., `session.js`)
2. Export a tool object with `name`, `description`, `inputSchema`, and `handler`
3. Import and add it to the `tools` array in both `index.js` and `remote.js`

Example:
```javascript
// src/modes/session.js
export const sessionTool = {
  name: 'browser_navigate',
  description: 'Navigate to URLs and interact with pages',
  inputSchema: { /* ... */ },
  async handler(args) { /* ... */ }
};
```

## Testing

Test the MCP server with an MCP client or use the remote server endpoints:

```bash
# Check if remote server is running
curl http://localhost:3001/health

# The SSE endpoint requires an MCP-compatible client
```

## Troubleshooting

1. **Connection Issues**: Ensure the browser automation stack is running (`./app.sh status`)
2. **Port Conflicts**: Check if ports 3001 (MCP) and 9941 (Browser API) are available
3. **Session Errors**: Sessions timeout after inactivity. The tool will create new sessions as needed