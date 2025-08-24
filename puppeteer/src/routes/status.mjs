/**
 * Status Routes & Controller
 * Provides API status endpoint
 */

import { Router } from 'express';
import { getTabStats } from '../services/tabService.mjs';
import { API_CONFIG } from '../config/browser.mjs';
import { successResponse } from '../utils/responseHelpers.mjs';

const router = Router();

// Status route (no tab management needed)
router.get('/status', (req, res) => {
  const stats = getTabStats();
  
  return successResponse(res, {
    status: 'Browser API is running',
    activeTabs: stats.total,
    maxTabs: stats.maxTabs,
    inactivityTimeout: API_CONFIG.inactivityTimeout / 1000 + ' seconds',
    endpoints: [
      'GET /sessions - List all sessions',
      'GET /sessions/:id - Get session info',
      'DELETE /sessions/:id - Close session',
      'POST /navigate - { url, sessionId? }',
      'POST /scroll/down - { amount?, sessionId? }',
      'POST /scroll/up - { amount?, sessionId? }',
      'POST /click/screen - { x, y, sessionId? }',
      'POST /click/element - { selector, sessionId? }',
      'POST /click/overlay - { number, sessionId? }',
      'POST /screenshot - { fullPage?, sessionId? }',
      'POST /overlay - { show, sessionId? }',
      'POST /get/html - { selector?, sessionId? }',
      'POST /get/markdown - { selector?, sessionId? }',
      'POST /get/text - { selector?, sessionId? }',
      'POST /get/links - { selector?, sessionId? }',
      'POST /get/metadata - { sessionId? }',
      'POST /search - { search, engine?, sessionId? }',
      'GET /search/engines - List available search engines',
      'POST /browser/restart - Restart browser',
      'GET /status'
    ],
    usage: 'Session-based API - commands auto-create sessions or use sessionId parameter'
  });
});

export default router;