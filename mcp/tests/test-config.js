#!/usr/bin/env node

// Test script to verify configuration loading
import { config } from '../src/config.js';

console.log('MCP Configuration:');
console.log('=================');
console.log(`Browser API URL: ${config.browserApiUrl}`);
console.log(`API Timeout: ${config.apiTimeout}ms`);
console.log(`Remote Port: ${config.remotePort}`);
console.log(`Remote URL: ${config.remoteUrl}`);
console.log(`Server Name: ${config.serverName}`);
console.log(`Server Version: ${config.serverVersion}`);
console.log(`Default Wait Time: ${config.defaultWaitTime}ms`);
console.log(`Development Mode: ${config.isDevelopment}`);

console.log('\nEnvironment Variables:');
console.log('=====================');
console.log(`API_URL: ${process.env.API_URL}`);
console.log(`MCP_PORT: ${process.env.MCP_PORT}`);
console.log(`MCP_URL: ${process.env.MCP_URL}`);
console.log(`NODE_ENV: ${process.env.NODE_ENV}`);

// Debug: Check if env file is being loaded
console.log('\nDebugging env loading:');
console.log('=====================');
import path from 'path';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.join(__dirname, '..', '..', '.env');
console.log(`Expected .env path: ${envPath}`);

import fs from 'fs';
try {
  const envExists = fs.existsSync(envPath);
  console.log(`Env file exists: ${envExists}`);
} catch (error) {
  console.log(`Error checking env file: ${error.message}`);
}