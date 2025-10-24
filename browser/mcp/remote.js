#!/usr/bin/env node

import express from 'express';
import cors from 'cors';
import axios from 'axios';
import { config } from './src/config.js';
import { browserClient, delay, formatError } from './src/helpers.js';

/**
 * Session Manager - Tracks client sessions and browser tabs
 */
class SessionManager {
  constructor() {
    this.sessions = new Map();
    this.sessionTimeout = 10 * 60 * 1000; // 10 minutes

    // Cleanup old sessions every minute
    setInterval(() => this.cleanupSessions(), 60000);
  }

  getClientId(req) {
    // Use X-Client-ID header or generate from IP/User-Agent
    const clientId = req.headers['x-client-id'] ||
                     `${req.ip}-${req.headers['user-agent']}`.replace(/[^a-zA-Z0-9-]/g, '-');
    return clientId;
  }

  async getSession(clientId) {
    const session = this.sessions.get(clientId);

    if (session) {
      session.lastAccess = Date.now();
      return session.sessionId;
    }

    return null;
  }

  async setSession(clientId, sessionId) {
    this.sessions.set(clientId, {
      sessionId,
      lastAccess: Date.now(),
      createdAt: Date.now()
    });
    console.log(`Created session for client ${clientId}: ${sessionId}`);
  }

  async clearSession(clientId) {
    this.sessions.delete(clientId);
    console.log(`Cleared session for client ${clientId}`);
  }

  cleanupSessions() {
    const now = Date.now();
    let cleaned = 0;

    for (const [clientId, session] of this.sessions.entries()) {
      if (now - session.lastAccess > this.sessionTimeout) {
        this.sessions.delete(clientId);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      console.log(`Cleaned up ${cleaned} expired sessions`);
    }
  }

  getStats() {
    return {
      activeSessions: this.sessions.size,
      sessions: Array.from(this.sessions.entries()).map(([clientId, session]) => ({
        clientId,
        sessionId: session.sessionId,
        ageSeconds: Math.floor((Date.now() - session.createdAt) / 1000),
        idleSeconds: Math.floor((Date.now() - session.lastAccess) / 1000)
      }))
    };
  }
}

/**
 * Remote Browser MCP Server with automatic session management
 */
class RemoteBrowserMCPServer {
  constructor() {
    this.app = express();
    this.sessionManager = new SessionManager();
    this.setupMiddleware();
    this.setupRoutes();
  }

  setupMiddleware() {
    this.app.use(cors());
    this.app.use(express.json());

    // Add client ID to request
    this.app.use((req, res, next) => {
      req.clientId = this.sessionManager.getClientId(req);
      next();
    });
  }

  setupRoutes() {
    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.json({
        status: 'ok',
        service: 'browser-mcp-remote',
        ...this.sessionManager.getStats()
      });
    });

    // Main MCP endpoint
    this.app.post('/mcp', async (req, res) => {
      await this.handleMCPRequest(req, res);
    });

    // Messages endpoint (alias)
    this.app.post('/mcp/messages', async (req, res) => {
      await this.handleMCPRequest(req, res);
    });
  }

  async handleMCPRequest(req, res) {
    try {
      console.log(`Received MCP message from client ${req.clientId}:`, req.body);

      const message = req.body;
      let response = await this.handleMCPMessage(message, req);

      res.status(200).json(response);
    } catch (error) {
      console.error('MCP handling error:', error);
      res.status(500).json({
        jsonrpc: '2.0',
        id: req.body?.id || null,
        error: {
          code: -32000,
          message: error.message
        }
      });
    }
  }

  async handleMCPMessage(message, req) {
    let response;

    // Handle MCP protocol messages
    switch (message.method) {
      case 'initialize':
        response = {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {}
            },
            serverInfo: {
              name: 'browser-automation-mcp',
              version: config.serverVersion
            }
          }
        };
        break;

      case 'tools/list':
        response = {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            tools: this.getTools()
          }
        };
        break;

      case 'tools/call':
        try {
          const result = await this.handleToolCall(
            message.params.name,
            message.params.arguments || {},
            req
          );
          response = {
            jsonrpc: '2.0',
            id: message.id,
            result: result
          };
        } catch (error) {
          console.error(`Tool call error for ${message.params.name}:`, error);
          response = {
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: -32000,
              message: formatError(error)
            }
          };
        }
        break;

      default:
        response = {
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32601,
            message: `Method not found: ${message.method}`
          }
        };
    }

    return response;
  }

  getTools() {
    return [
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
    ];
  }

  async handleToolCall(toolName, args, req) {
    const clientId = req.clientId;

    // Get or create session for this client
    let sessionId = await this.sessionManager.getSession(clientId);

    try {
      switch (toolName) {
        case 'navigate':
          return await this.toolNavigate(args, clientId);

        case 'screenshot':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolScreenshot(args, sessionId);

        case 'get_markdown':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolGetMarkdown(sessionId);

        case 'get_html':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolGetHtml(sessionId);

        case 'click':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolClick(args, sessionId);

        case 'scroll_down':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolScrollDown(args, sessionId);

        case 'scroll_up':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolScrollUp(args, sessionId);

        case 'type':
          if (!sessionId) {
            throw new Error('No active session. Please navigate to a URL first.');
          }
          return await this.toolType(args, sessionId);

        default:
          throw new Error(`Unknown tool: ${toolName}`);
      }
    } catch (error) {
      // If session error, try to recover by clearing session
      if (error.message.includes('session') || error.message.includes('Session')) {
        await this.sessionManager.clearSession(clientId);
      }
      throw error;
    }
  }

  // Tool implementations

  async toolNavigate(args, clientId) {
    const { url } = args;

    try {
      // Get existing session (tab ID) for this client
      let tabId = await this.sessionManager.getSession(clientId);

      // Navigate using existing tab or null to use active tab
      const navigateResponse = await browserClient.navigate(url, tabId);

      // Store the session ID (tabId) returned by the browser API
      await this.sessionManager.setSession(clientId, navigateResponse.sessionId);

      // Wait for page to load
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

  async toolScreenshot(args, sessionId) {
    const { fullPage = false } = args;

    try {
      const response = await browserClient.screenshot(sessionId, fullPage);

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

  async toolGetMarkdown(sessionId) {
    try {
      const response = await browserClient.getMarkdown(sessionId);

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

  async toolGetHtml(sessionId) {
    try {
      const response = await browserClient.getHtml(sessionId);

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

  async toolClick(args, sessionId) {
    const { x, y } = args;

    try {
      const response = await browserClient.clickViewport(sessionId, x, y);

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

  async toolScrollDown(args, sessionId) {
    const { amount = 300 } = args;

    try {
      const response = await browserClient.scrollDown(sessionId, amount);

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

  async toolScrollUp(args, sessionId) {
    const { amount = 300 } = args;

    try {
      const response = await browserClient.scrollUp(sessionId, amount);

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

  async toolType(args, sessionId) {
    const { text } = args;

    try {
      const response = await browserClient.type(sessionId, text);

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

  async ensureBrowserExists() {
    try {
      // Check if 'mcp' browser exists
      const response = await axios.get(`${config.browserApiUrl}/browsers`);
      const browsers = response.data.browsers || [];

      const mcpBrowser = browsers.find(b => b.name === 'mcp');

      if (!mcpBrowser) {
        console.log('Creating MCP browser instance...');
        await axios.post(`${config.browserApiUrl}/browsers`, {
          name: 'mcp',
          config: {}
        });
        console.log('MCP browser created successfully');
      } else {
        console.log('MCP browser already exists');
      }
    } catch (error) {
      console.error('Failed to ensure MCP browser exists:', error.message);
      throw error;
    }
  }

  async start(port = config.remotePort) {
    // Ensure browser exists before starting server
    await this.ensureBrowserExists();

    this.app.listen(port, () => {
      console.log(`Browser MCP Remote Server running on http://localhost:${port}`);
      console.log(`MCP endpoint: http://localhost:${port}/mcp`);
      console.log(`Health check: http://localhost:${port}/health`);
      console.log(`\nSession management enabled - tracking LLM interactions automatically`);
    });
  }
}

// Main execution
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = new RemoteBrowserMCPServer();
  server.start().catch(error => {
    console.error('Failed to start MCP server:', error);
    process.exit(1);
  });
}

export default RemoteBrowserMCPServer;
