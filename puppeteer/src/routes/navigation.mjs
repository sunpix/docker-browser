/**
 * Navigation Routes & Controllers
 * Handles page navigation and scrolling using sessions
 */

import { Router } from 'express';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';
import { executeInSession } from '../services/sessionManager.mjs';
import { ensureBrowserRunning } from '../services/browserService.mjs';

const router = Router();

// Helper function to normalize URL
const normalizeUrl = (url) => {
  if (!url) return null;
  
  // Add https:// if no protocol is specified
  if (!url.includes('://')) {
    url = 'https://' + url;
  }
  
  return url;
};

// Navigate to a URL - POST /navigate
router.post('/navigate', asyncHandler(async (req, res) => {
  const { url, sessionId } = req.body;
  
  if (!url) {
    return errorResponse(res, 'url is required', 400);
  }
  
  const normalizedUrl = normalizeUrl(url);
  
  // Ensure browser is running before navigation
  await ensureBrowserRunning();
  
  const result = await executeInSession(sessionId, async (session) => {
    await session.page.goto(normalizedUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    return {
      url: normalizedUrl,
      message: `Navigated to ${normalizedUrl}`
    };
  });
  
  return successResponse(res, result);
}));

// Scroll down on the page - POST /down
router.post('/down', asyncHandler(async (req, res) => {
  const { amount = 500, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    await session.page.evaluate((pixels) => {
      window.scrollBy(0, pixels);
    }, amount);
    
    return {
      message: `Scrolled down ${amount}px`
    };
  });
  
  return successResponse(res, result);
}));

// Scroll up on the page - POST /up
router.post('/up', asyncHandler(async (req, res) => {
  const { amount = 500, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    await session.page.evaluate((pixels) => {
      window.scrollBy(0, -pixels);
    }, amount);
    
    return {
      message: `Scrolled up ${amount}px`
    };
  });
  
  return successResponse(res, result);
}));

// Go back in browser history - POST /back
router.post('/back', asyncHandler(async (req, res) => {
  const { sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    await session.page.goBack({ waitUntil: 'networkidle2', timeout: 30000 });
    const currentUrl = session.page.url();
    
    return {
      url: currentUrl,
      message: 'Navigated back in browser history'
    };
  });
  
  return successResponse(res, result);
}));

// Go forward in browser history - POST /forward
router.post('/forward', asyncHandler(async (req, res) => {
  const { sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    await session.page.goForward({ waitUntil: 'networkidle2', timeout: 30000 });
    const currentUrl = session.page.url();
    
    return {
      url: currentUrl,
      message: 'Navigated forward in browser history'
    };
  });
  
  return successResponse(res, result);
}));

export default router;