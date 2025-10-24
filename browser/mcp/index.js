#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { config } from './src/config.js';
import { browserClient, delay, formatError } from './src/helpers.js';

/**
 * Browser Automation MCP Server - stdio version
 * This version is for use with local MCP clients via stdio
 * For remote HTTP access, use remote.js instead
 */

// Session tracking for stdio mode (single client)
let currentSessionId = null;

/**
 * Get or create session for stdio client
 */
async function getSession() {
  return currentSessionId;
}

/**
 * Set session for stdio client
 */
async function setSession(sessionId) {
  currentSessionId = sessionId;
  console.error(`Session set: ${sessionId}`);
}

/**
 * Tool handlers
 */

async function handleNavigate(args) {
  const { url } = args;

  try {
    const navigateResponse = await browserClient.navigate(url, currentSessionId);
    await setSession(navigateResponse.sessionId);
    await delay(2000);

    return {
      content: [{
        type: 'text',
        text: `Navigated to: ${navigateResponse.url}\nTitle: ${navigateResponse.title || 'Untitled'}`
      }]
    };
  } catch (error) {
    throw new Error(`Navigation failed: ${formatError(error)}`);
  }
}

async function handleScreenshot(args) {
  const { fullPage = false } = args;

  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    const response = await browserClient.screenshot(currentSessionId, fullPage);
    return {
      content: [{
        type: 'image',
        data: response.screenshot,
        mimeType: 'image/png'
      }]
    };
  } catch (error) {
    throw new Error(`Screenshot failed: ${formatError(error)}`);
  }
}

async function handleGetMarkdown() {
  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    const response = await browserClient.getMarkdown(currentSessionId);
    return {
      content: [{
        type: 'text',
        text: response.markdown
      }]
    };
  } catch (error) {
    throw new Error(`Get markdown failed: ${formatError(error)}`);
  }
}

async function handleGetHtml() {
  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    const response = await browserClient.getHtml(currentSessionId);
    return {
      content: [{
        type: 'text',
        text: response.html
      }]
    };
  } catch (error) {
    throw new Error(`Get HTML failed: ${formatError(error)}`);
  }
}

async function handleClick(args) {
  const { x, y } = args;

  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    await browserClient.clickViewport(currentSessionId, x, y);
    return {
      content: [{
        type: 'text',
        text: `Clicked at coordinates (${x}, ${y})`
      }]
    };
  } catch (error) {
    throw new Error(`Click failed: ${formatError(error)}`);
  }
}

async function handleScrollDown(args) {
  const { amount = 300 } = args;

  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    await browserClient.scrollDown(currentSessionId, amount);
    return {
      content: [{
        type: 'text',
        text: `Scrolled down ${amount} pixels`
      }]
    };
  } catch (error) {
    throw new Error(`Scroll down failed: ${formatError(error)}`);
  }
}

async function handleScrollUp(args) {
  const { amount = 300 } = args;

  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    await browserClient.scrollUp(currentSessionId, amount);
    return {
      content: [{
        type: 'text',
        text: `Scrolled up ${amount} pixels`
      }]
    };
  } catch (error) {
    throw new Error(`Scroll up failed: ${formatError(error)}`);
  }
}

async function handleType(args) {
  const { text } = args;

  if (!currentSessionId) {
    throw new Error('No active session. Please navigate to a URL first.');
  }

  try {
    await browserClient.type(currentSessionId, text);
    return {
      content: [{
        type: 'text',
        text: `Typed: "${text}"`
      }]
    };
  } catch (error) {
    throw new Error(`Type failed: ${formatError(error)}`);
  }
}

/**
 * Main server setup
 */
const server = new Server(
  {
    name: 'browser-automation-mcp',
    version: config.serverVersion,
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// List available tools
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'navigate',
      description: 'Navigate to a URL in the browser',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'The URL to navigate to'
          }
        },
        required: ['url']
      }
    },
    {
      name: 'screenshot',
      description: 'Take a screenshot of the current page',
      inputSchema: {
        type: 'object',
        properties: {
          fullPage: {
            type: 'boolean',
            description: 'Whether to capture the full page or just viewport',
            default: false
          }
        }
      }
    },
    {
      name: 'get_markdown',
      description: 'Get the current page content as markdown',
      inputSchema: {
        type: 'object',
        properties: {}
      }
    },
    {
      name: 'get_html',
      description: 'Get the current page HTML',
      inputSchema: {
        type: 'object',
        properties: {}
      }
    },
    {
      name: 'click',
      description: 'Click at specific coordinates on the page',
      inputSchema: {
        type: 'object',
        properties: {
          x: {
            type: 'number',
            description: 'X coordinate (viewport)'
          },
          y: {
            type: 'number',
            description: 'Y coordinate (viewport)'
          }
        },
        required: ['x', 'y']
      }
    },
    {
      name: 'scroll_down',
      description: 'Scroll down on the page',
      inputSchema: {
        type: 'object',
        properties: {
          amount: {
            type: 'number',
            description: 'Pixels to scroll down (default: 300)',
            default: 300
          }
        }
      }
    },
    {
      name: 'scroll_up',
      description: 'Scroll up on the page',
      inputSchema: {
        type: 'object',
        properties: {
          amount: {
            type: 'number',
            description: 'Pixels to scroll up (default: 300)',
            default: 300
          }
        }
      }
    },
    {
      name: 'type',
      description: 'Type text into the currently focused element',
      inputSchema: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'The text to type'
          }
        },
        required: ['text']
      }
    }
  ]
}));

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'navigate':
        return await handleNavigate(args || {});
      case 'screenshot':
        return await handleScreenshot(args || {});
      case 'get_markdown':
        return await handleGetMarkdown();
      case 'get_html':
        return await handleGetHtml();
      case 'click':
        return await handleClick(args || {});
      case 'scroll_down':
        return await handleScrollDown(args || {});
      case 'scroll_up':
        return await handleScrollUp(args || {});
      case 'type':
        return await handleType(args || {});
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    // Clear session on error
    if (error.message.includes('session') || error.message.includes('Session')) {
      currentSessionId = null;
    }
    throw error;
  }
});

// Start the stdio server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Browser Automation MCP Server running on stdio');
}

main().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});
