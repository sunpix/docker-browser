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

class RemoteBrowserMCPServer {
  constructor() {
    this.app = express();
    
    // Available tools
    this.tools = [
      fetchTool,
      // Future tools will be added here:
      // sessionTool, overlayTool, etc.
    ];
    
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

    // MCP endpoint for HTTP-based protocol (Claude Code expects this)
    this.app.post('/mcp', async (req, res) => {
      try {
        console.log('Received MCP HTTP message:', req.body);
        
        const message = req.body;
        let response = await this.handleMCPMessage(message);
        
        res.status(200).json(response);
      } catch (error) {
        console.error('MCP HTTP message handling error:', error);
        res.status(500).json({ 
          jsonrpc: '2.0',
          id: req.body?.id || null,
          error: {
            code: -32000,
            message: error.message
          }
        });
      }
    });

    // Message endpoint for MCP - handle POST requests from Claude Code
    this.app.post('/mcp/messages', async (req, res) => {
      try {
        console.log('Received MCP /messages:', req.body);
        
        const message = req.body;
        let response = await this.handleMCPMessage(message);
        
        res.status(200).json(response);
      } catch (error) {
        console.error('MCP /messages handling error:', error);
        res.status(500).json({ 
          jsonrpc: '2.0',
          id: req.body?.id || null,
          error: {
            code: -32000,
            message: error.message
          }
        });
      }
    });
  }

  async handleMCPMessage(message) {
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
            tools: this.tools.map(tool => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
            }))
          }
        };
        break;
        
      case 'tools/call':
        try {
          const tool = this.tools.find(t => t.name === message.params.name);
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

  createMCPServer() {
    const server = new Server(
      {
        name: `${config.serverName}-remote`,
        version: config.serverVersion,
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    // Handle tool listing
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    }));

    // Handle tool execution
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const tool = this.tools.find(t => t.name === request.params.name);
      
      if (!tool) {
        throw new Error(`Unknown tool: ${request.params.name}`);
      }
      
      return await tool.handler(request.params.arguments);
    });

    return server;
  }

  start() {
    this.app.listen(config.remotePort, () => {
      console.log(`Browser MCP Remote Server running on http://localhost:${config.remotePort}`);
      console.log(`SSE endpoint: http://localhost:${config.remotePort}/mcp/sse`);
    });
  }
}

// Main execution
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = new RemoteBrowserMCPServer();
  server.start();
}

export default RemoteBrowserMCPServer;