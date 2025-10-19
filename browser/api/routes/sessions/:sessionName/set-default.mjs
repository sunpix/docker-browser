/**
 * /sessions/:sessionName/set-default
 * Set a session as the default
 */

import * as sessionManager from '../../../services/sessionManager.mjs';

/**
 * PUT /sessions/:sessionName/set-default
 * Set this session as the default for new browsers
 */
async function setDefaultSession(req, res) {
  try {
    const { sessionName } = req.params;

    await sessionManager.setDefaultSession(sessionName);

    res.json({
      success: true,
      message: `Session '${sessionName}' set as default`,
      default: sessionName
    });
  } catch (error) {
    console.error('Set default session error:', error);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
}

export default { method: 'put', handler: setDefaultSession };
