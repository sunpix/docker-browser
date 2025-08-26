#!/usr/bin/env node

import express from 'express';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import cors from 'cors';
import { config } from './src/config.js';
import { fetchTool } from './src/modes/fetch.js';
import { overlayTools } from './src/modes/overlay.js';
import { sessionTools } from './src/modes/session.js';

class RemoteBrowserMCPServer {
  constructor() {
    this.app = express();
    
    // Tool sets for different endpoints
    this.toolSets = {
      fetch: [fetchTool],
      overlay: [fetchTool, ...overlayTools],
      session: [fetchTool, ...sessionTools]
    };
    
    this.setupMiddleware();
    this.setupRoutes();
  }

  setupMiddleware() {
    this.app.use(cors());
    this.app.use(express.json());
  }

  setupRoutes() {
    // Health check endpoint
    this.app.get('/health', (req, res) => {
      res.json({ status: 'ok', service: 'browser-mcp-remote' });
    });

    // Create MCP endpoints for each tool set
    this.createMCPEndpoints('/fetch/mcp', 'fetch');
    this.createMCPEndpoints('/overlay/mcp', 'overlay');
    this.createMCPEndpoints('/session/mcp', 'session');
  }

  createMCPEndpoints(basePath, toolSetName) {
    const tools = this.toolSets[toolSetName];
    
    // Main MCP endpoint
    this.app.post(basePath, async (req, res) => {
      await this.handleMCPRequest(req, res, tools, toolSetName);
    });

    // Messages endpoint
    this.app.post(`${basePath}/messages`, async (req, res) => {
      await this.handleMCPRequest(req, res, tools, toolSetName);
    });
  }

  async handleMCPRequest(req, res, tools, toolSetName) {
    try {
      console.log(`Received MCP ${toolSetName} message:`, req.body);
      
      const message = req.body;
      let response = await this.handleMCPMessage(message, tools);
      
      res.status(200).json(response);
    } catch (error) {
      console.error(`MCP ${toolSetName} handling error:`, error);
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

  async handleMCPMessage(message, tools) {
    let response;
    
    // Handle MCP protocol messages
    switch (message.method) {
      case 'initialize':
        response = {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {
              tools: {}
            },
            serverInfo: {
              name: `${config.serverName}-remote`,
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
            tools: tools.map(tool => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
            }))
          }
        };
        break;
        
      case 'tools/call':
        try {
          const tool = tools.find(t => t.name === message.params.name);
          if (!tool) {
            throw new Error(`Unknown tool: ${message.params.name}`);
          }
          const result = await tool.handler(message.params.arguments);
          response = {
            jsonrpc: '2.0',
            id: message.id,
            result: result
          };
        } catch (error) {
          response = {
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: -32000,
              message: error.message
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

  start(port = config.remotePort) {
    this.app.listen(port, () => {
      console.log(`Browser MCP Remote Server running on http://localhost:${port}`);
      console.log(`Fetch endpoint: http://localhost:${port}/fetch/mcp`);
      console.log(`Overlay endpoint: http://localhost:${port}/overlay/mcp`);
      console.log(`Session endpoint: http://localhost:${port}/session/mcp`);
    });
  }
}

// Main execution
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = new RemoteBrowserMCPServer();
  server.start();
}

export default RemoteBrowserMCPServer;