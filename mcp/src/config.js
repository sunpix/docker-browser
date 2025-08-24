import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables from parent directory
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

export const config = {
  // Browser API Configuration  
  browserApiUrl: process.env.API_URL || 'http://localhost:9941',
  apiTimeout: 60000, // 60 seconds timeout for browser operations
  
  // MCP Server Configuration
  remotePort: parseInt(process.env.MCP_PORT) || 3001,
  remoteUrl: process.env.MCP_URL || `http://localhost:${parseInt(process.env.MCP_PORT) || 3001}`,
  
  // Server Metadata
  serverName: 'browser-automation',
  serverVersion: '1.0.0',
  
  // Default wait times
  defaultWaitTime: 2000, // Default time to wait after page load
  
  // Development
  isDevelopment: process.env.NODE_ENV !== 'production',
};

export default config;