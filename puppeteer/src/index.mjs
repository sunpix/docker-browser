/**
 * Browser Control API Server
 * Professional modular architecture with functional programming
 */

import express from 'express';
import { initializeBrowser } from './services/browserService.mjs';
import { clearAllSessions } from './services/sessionManager.mjs';
import { API_CONFIG } from './config/browser.mjs';

// Import route modules
import sessionRoutes from './routes/sessions.mjs';
import browserRoutes from './routes/browser.mjs';
import navigationRoutes from './routes/navigation.mjs';
import interactionRoutes from './routes/interaction.mjs';
import contentRoutes from './routes/content.mjs';
import statusRoutes from './routes/status.mjs';
import searchRoutes from './routes/search.mjs';
import systemRoutes from './routes/system.mjs';

// Enable debug mode
process.env.DEBUG = "puppeteer:*";

const app = express();

// Middleware
app.use(express.json({ limit: '10mb' }));

// JSON parsing error handler (must be placed before routes)
app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
    return res.status(400).json({
      error: 'Invalid JSON format in request body'
    });
  }
  next(error);
});

// Routes
app.use('/sessions', sessionRoutes);
app.use('/browser', browserRoutes);
app.use(navigationRoutes); // Direct routes: /navigate
app.use('/scroll', navigationRoutes); // Scroll routes: /scroll/down, /scroll/up  
app.use('/click', interactionRoutes); // Click routes: /click/screen (system), /click/viewport (browser), /click/element, /click/link, /click/click-overlay
app.use(interactionRoutes); // Direct routes: /screenshot, /overlay, /key, /type
app.use('/get', contentRoutes); // Content routes: /get/html, /get/markdown, /get/text, /get/links, /get/metadata
app.use(statusRoutes); // Direct routes: /status
app.use('/search', searchRoutes); // Search routes: /search, /search/engines
app.use('/system', systemRoutes); // System routes: /system/screen

// Global error handler (must be last middleware)
app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  
  // Don't send error details in production
  const isDevelopment = process.env.NODE_ENV !== 'production';
  
  res.status(error.statusCode || 500).json({
    error: error.message || 'Internal server error',
    ...(isDevelopment && { details: error.stack })
  });
});

// 404 handler for unknown routes
app.use('*', (req, res) => {
  res.status(404).json({
    error: `Route ${req.method} ${req.originalUrl} not found`
  });
});

/**
 * Initialize and start the application
 */
const startApplication = async () => {
  try {
    // Initialize browser
    await initializeBrowser();
    
    // Start HTTP server
    app.listen(API_CONFIG.port, () => {
      console.log(`Browser control API running at http://localhost:${API_CONFIG.port}`);
    });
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
    // Close all browser sessions
    await clearAllSessions();
    
    // Close browser instance
    const { getBrowser } = await import('./services/browserService.mjs');
    const browser = getBrowser();
    if (browser) {
      await browser.close();
    }
    
    console.log('Browser control API shut down successfully');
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