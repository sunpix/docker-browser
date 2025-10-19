/**
 * /sessions
 * Session profile collection endpoints
 */

import * as sessionManager from '../../services/sessionManager.mjs';

/**
 * GET /sessions
 * List all session profiles
 */
async function listSessions(req, res) {
  try {
    const sessions = await sessionManager.listSessions();
    const defaultSession = await sessionManager.getDefaultSession();

    res.json({
      success: true,
      sessions,
      default: defaultSession,
      total: sessions.length
    });
  } catch (error) {
    console.error('List sessions error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * POST /sessions
 * Create a new session profile
 */
async function createSession(req, res) {
  try {
    const { name, forkFrom } = req.body;

    if (!name) {
      return res.status(400).json({
        success: false,
        error: 'Session name is required'
      });
    }

    const result = await sessionManager.createSession(name, { forkFrom });

    res.json({
      success: true,
      session: result
    });
  } catch (error) {
    console.error('Create session error:', error);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
}

export default [
  { method: 'get', handler: listSessions },
  { method: 'post', handler: createSession }
];
