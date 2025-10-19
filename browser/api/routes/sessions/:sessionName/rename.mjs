/**
 * /sessions/:sessionName/rename
 * Rename a session profile
 */

import * as sessionManager from '../../../services/sessionManager.mjs';

/**
 * PUT /sessions/:sessionName/rename
 * Rename a session profile
 */
async function renameSession(req, res) {
  try {
    const { sessionName } = req.params;
    const { newName } = req.body;

    if (!newName) {
      return res.status(400).json({
        success: false,
        error: 'New session name is required'
      });
    }

    const result = await sessionManager.renameSession(sessionName, newName);

    res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error('Rename session error:', error);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
}

export default { method: 'put', handler: renameSession };
