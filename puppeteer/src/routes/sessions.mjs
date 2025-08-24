/**
 * Session Routes & Controllers
 * Handles session management and status
 */

import { Router } from 'express';
import { 
  getAllSessions,
  getSession,
  removeSession,
  getSessionStats,
  clearAllSessions
} from '../services/sessionManager.mjs';
import { getBrowserDebugInfo } from '../services/browserService.mjs';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';

const router = Router();

// List all active sessions - GET /sessions
router.get('/', asyncHandler(async (req, res) => {
  const stats = getSessionStats();
  const debugInfo = await getBrowserDebugInfo();
  
  return successResponse(res, {
    sessions: stats.sessions,
    total: stats.total,
    maxSessions: stats.maxSessions,
    debug: debugInfo
  });
}));

// Get specific session info - GET /sessions/:id
router.get('/:id', asyncHandler(async (req, res) => {
  const sessionId = req.params.id;
  
  const session = getSession(sessionId);
  if (!session) {
    return errorResponse(res, 'Session not found', 404);
  }
  
  return successResponse(res, {
    sessionId,
    sessionInfo: session.getInfo(),
    message: `Session ${sessionId} details`
  });
}));

// Close specific session - DELETE /sessions/:id
router.delete('/:id', asyncHandler(async (req, res) => {
  const sessionId = req.params.id;
  
  const session = getSession(sessionId);
  if (!session) {
    return errorResponse(res, 'Session not found', 404);
  }
  
  await removeSession(sessionId);
  
  return successResponse(res, {
    message: `Session ${sessionId} closed`
  });
}));

// Clear all sessions - DELETE /sessions
router.delete('/', asyncHandler(async (req, res) => {
  await clearAllSessions();
  
  return successResponse(res, {
    message: 'All sessions cleared'
  });
}));

export default router;