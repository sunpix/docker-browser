/**
 * /sessions/:sessionName
 * Individual session profile endpoints
 */

import * as sessionManager from '../../../services/sessionManager.mjs';

/**
 * GET /sessions/:sessionName
 * Get session profile details
 */
async function getSession(req, res) {
  try {
    const { sessionName } = req.params;
    const session = await sessionManager.getSession(sessionName);

    res.json({
      success: true,
      session
    });
  } catch (error) {
    console.error('Get session error:', error);
    res.status(404).json({
      success: false,
      error: error.message
    });
  }
}

/**
 * DELETE /sessions/:sessionName
 * Delete a session profile
 */
async function deleteSession(req, res) {
  try {
    const { sessionName } = req.params;
    const force = req.query.force === 'true';

    const result = await sessionManager.deleteSession(sessionName, { force });

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Delete session error:', error);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
}

export default [
  { method: 'get', handler: getSession },
  { method: 'delete', handler: deleteSession }
];
