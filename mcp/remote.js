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

    // SSE endpoint for MCP
    this.app.get('/mcp/sse', async (req, res) => {
      const transport = new SSEServerTransport('/mcp/messages', res);
      const server = this.createMCPServer();
      await server.connect(transport);
    });

    // Message endpoint for MCP
    this.app.post('/mcp/messages', async (req, res) => {
      // This endpoint is handled by SSEServerTransport
      res.status(404).json({ error: 'Use SSE endpoint at /mcp/sse' });
    });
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