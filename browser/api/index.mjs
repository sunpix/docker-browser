/**
 * Multi-Browser Control API Server
 * Supports multiple independent browser instances
 */

import express from 'express';
import { clearAllBrowsers } from './services/browserManager.mjs';
import { API_CONFIG } from './config/browser.mjs';
import { loadRoutesNested } from './utils/routeLoader.mjs';
import { startVncProxy, stopVncProxy } from './services/vncProxy.mjs';
import { stopAllVncSessions } from './services/vncLifecycle.mjs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Enable debug mode
process.env.DEBUG = "puppeteer:*";

const app = express();

// Middleware
app.use(express.json({ limit: '10mb' }));

// Add CORS headers to allow requests from any origin
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }

  next();
});

// Serve static files from public directory (dashboard)
app.use(express.static(join(__dirname, 'public')));

// JSON parsing error handler (must be placed before routes)
app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
    return res.status(400).json({
      success: false,
      error: 'Invalid JSON format in request body'
    });
  }
  next(error);
});

// Auto-discover and mount all routes
console.log('\n🔍 Auto-discovering routes...\n');
const routesPath = join(__dirname, 'routes');
const router = await loadRoutesNested(routesPath);
app.use('/', router);
console.log('\n✅ All routes loaded successfully!\n');

// Global status endpoint
app.get('/status', async (req, res) => {
  try {
    const { listBrowsers } = await import('./services/browserManager.mjs');
    const browsers = await listBrowsers();
    
    let totalTabs = 0;
    let totalMemory = 0;
    
    for (const browser of browsers) {
      totalTabs += browser.tabs || 0;
      const memoryMatch = browser.memory?.match(/(\d+)MB/);
      if (memoryMatch) {
        totalMemory += parseInt(memoryMatch[1]);
      }
    }
    
    res.json({
      success: true,
      api: 'running',
      browsers: browsers.length,
      totalTabs,
      memory: `${totalMemory}MB`,
      uptime: formatUptime(process.uptime())
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    success: true, 
    status: 'healthy',
    version: '2.0.0',
    architecture: 'multi-browser'
  });
});

// Global error handler (must be last middleware)
app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  
  // Don't send error details in production
  const isDevelopment = process.env.NODE_ENV !== 'production';
  
  res.status(error.statusCode || 500).json({
    success: false,
    error: error.message || 'Internal server error',
    ...(isDevelopment && { details: error.stack })
  });
});

// 404 handler for unknown routes
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    error: `Route ${req.method} ${req.originalUrl} not found`
  });
});

/**
 * Format uptime in human-readable format
 */
function formatUptime(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

/**
 * Initialize and start the application
 */
const startApplication = async () => {
  try {
    // No need to initialize a single browser anymore
    console.log('Multi-Browser API starting...');

    // Start HTTP server
    app.listen(API_CONFIG.port, () => {
      console.log(`Multi-Browser Control API running at http://localhost:${API_CONFIG.port}`);
      console.log('Ready to create browser instances on demand');
    });

    // Start VNC proxy server
    const VNC_PROXY_PORT = parseInt(process.env.VNC_PROXY_PORT) || 9950;
    console.log('\nStarting VNC Proxy...');
    startVncProxy(VNC_PROXY_PORT);
    console.log('');

    // Attach overlay persistence to existing tabs (in case of server restart)
    const { attachOverlayPersistenceToExistingTabs } = await import('./services/multiBrowserTabManager.mjs');
    await attachOverlayPersistenceToExistingTabs();
  } catch (error) {
    console.error("Failed to start application:", error);
    process.exit(1);
  }
};

/**
 * Graceful shutdown handler
 */
const gracefulShutdown = async (signal) => {
  console.log(`\n${signal} received. Shutting down gracefully...`);

  try {
    // Stop all VNC sessions
    await stopAllVncSessions();

    // Stop VNC proxy
    stopVncProxy();

    // Close all browser instances (this will also clean up any remaining VNC sessions)
    await clearAllBrowsers();

    console.log('Multi-Browser Control API shut down successfully');
    process.exit(0);
  } catch (error) {
    console.error('Error during shutdown:', error);
    process.exit(1);
  }
};

/**
 * Error handlers for unhandled errors
 */
const setupErrorHandlers = () => {
  process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
    // Keep process running for stability
  });
  
  process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
    // Keep process running for stability
  });
  
  // Handle shutdown signals
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
};

// Initialize application
setupErrorHandlers();
startApplication();