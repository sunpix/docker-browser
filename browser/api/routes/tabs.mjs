/**
 * Tab Routes & Controllers
 * This file is deprecated - all tab functionality has been replaced by session management
 * See sessionManager.mjs and routes/sessions.mjs for current implementation
 */

import { Router } from 'express';
import { errorResponse } from '../utils/responseHelpers.mjs';

const router = Router();

// All tab routes are deprecated and removed
// Users should use session-based endpoints instead
router.all('*', (req, res) => {
  return errorResponse(res, 'Tab routes are deprecated. Use session-based endpoints instead. See /sessions for current implementation.', 410);
});

export default router;