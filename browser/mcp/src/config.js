import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load environment variables from parent directory
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

export const config = {
  // Browser API Configuration  
  // Use internal port 3000 when running inside Docker container
  browserApiUrl: process.env.INTERNAL_API_URL || `http://localhost:${process.env.API_PORT || 3000}`,
  apiTimeout: 60000, // 60 seconds timeout for browser operations
  
  // MCP Server Configuration
  remotePort: parseInt(process.env.MCP_PORT) || 3001,
  remoteUrl: process.env.MCP_URL || `http://localhost:${parseInt(process.env.MCP_PORT) || 3001}`,
  
  // Server Metadata
  serverName: 'docker-browser',
  serverVersion: '1.0.0',
  
  // Default wait times
  defaultWaitTime: 2000, // Default time to wait after page load
  
  // Development
  isDevelopment: process.env.NODE_ENV !== 'production',
};

export default config;