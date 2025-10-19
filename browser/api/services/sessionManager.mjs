/**
 * Session Manager Service
 * Manages browser session profiles (user data directories)
 */

import path from 'path';
import fs from 'fs/promises';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

// Base directory for session profiles
const SESSIONS_BASE_DIR = '/home/user/.config/chromium/sessions';
const DEFAULT_SESSION_FILE = path.join(SESSIONS_BASE_DIR, '.default');

/**
 * Initialize sessions directory
 */
async function initSessionsDir() {
  await fs.mkdir(SESSIONS_BASE_DIR, { recursive: true });
}

/**
 * Get the default session name
 * @returns {Promise<string|null>} Default session name or null
 */
export async function getDefaultSession() {
  try {
    await initSessionsDir();
    const defaultName = await fs.readFile(DEFAULT_SESSION_FILE, 'utf8');
    return defaultName.trim();
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/**
 * Set the default session
 * @param {string} sessionName - Session name to set as default
 * @returns {Promise<void>}
 */
export async function setDefaultSession(sessionName) {
  await initSessionsDir();

  // Verify session exists
  const sessionPath = path.join(SESSIONS_BASE_DIR, sessionName);
  try {
    await fs.access(sessionPath);
  } catch (error) {
    throw new Error(`Session '${sessionName}' does not exist`);
  }

  await fs.writeFile(DEFAULT_SESSION_FILE, sessionName, 'utf8');
}

/**
 * Get directory size in human-readable format
 * @param {string} dirPath - Directory path
 * @returns {Promise<string>} Formatted size
 */
async function getDirectorySize(dirPath) {
  try {
    const { stdout } = await execAsync(`du -sh "${dirPath}" 2>/dev/null | cut -f1`);
    return stdout.trim() || '0B';
  } catch (error) {
    return 'unknown';
  }
}

/**
 * Get directory creation time
 * @param {string} dirPath - Directory path
 * @returns {Promise<Date|null>} Creation date or null
 */
async function getCreationTime(dirPath) {
  try {
    const stats = await fs.stat(dirPath);
    return stats.birthtime || stats.mtime;
  } catch (error) {
    return null;
  }
}

/**
 * Check if session is currently in use by any browser
 * @param {string} sessionName - Session name
 * @returns {Promise<Array<string>>} Array of browser IDs using this session
 */
async function getSessionUsage(sessionName) {
  const { getAllBrowsers } = await import('./browserManager.mjs');
  const browsers = getAllBrowsers();
  const sessionPath = path.join(SESSIONS_BASE_DIR, sessionName);
  const usingBrowsers = [];

  for (const [browserId, browserInfo] of browsers) {
    if (browserInfo.userDataDir === sessionPath) {
      usingBrowsers.push(browserId);
    }
  }

  return usingBrowsers;
}

/**
 * List all session profiles
 * @returns {Promise<Array>} List of sessions with metadata
 */
export async function listSessions() {
  await initSessionsDir();

  try {
    const entries = await fs.readdir(SESSIONS_BASE_DIR, { withFileTypes: true });
    const sessionDirs = entries.filter(entry =>
      entry.isDirectory() && !entry.name.startsWith('.')
    );

    const defaultSession = await getDefaultSession();
    const sessions = [];

    for (const dir of sessionDirs) {
      const sessionPath = path.join(SESSIONS_BASE_DIR, dir.name);
      const size = await getDirectorySize(sessionPath);
      const created = await getCreationTime(sessionPath);
      const inUseBy = await getSessionUsage(dir.name);

      sessions.push({
        name: dir.name,
        path: sessionPath,
        size,
        created,
        isDefault: dir.name === defaultSession,
        inUse: inUseBy.length > 0,
        usedBy: inUseBy
      });
    }

    // Sort by creation time (newest first)
    sessions.sort((a, b) => {
      if (!a.created) return 1;
      if (!b.created) return -1;
      return b.created - a.created;
    });

    return sessions;
  } catch (error) {
    console.error('Error listing sessions:', error);
    return [];
  }
}

/**
 * Get session details
 * @param {string} sessionName - Session name
 * @returns {Promise<Object>} Session details
 */
export async function getSession(sessionName) {
  await initSessionsDir();

  const sessionPath = path.join(SESSIONS_BASE_DIR, sessionName);

  try {
    await fs.access(sessionPath);
  } catch (error) {
    throw new Error(`Session '${sessionName}' does not exist`);
  }

  const size = await getDirectorySize(sessionPath);
  const created = await getCreationTime(sessionPath);
  const defaultSession = await getDefaultSession();
  const inUseBy = await getSessionUsage(sessionName);

  return {
    name: sessionName,
    path: sessionPath,
    size,
    created,
    isDefault: sessionName === defaultSession,
    inUse: inUseBy.length > 0,
    usedBy: inUseBy
  };
}

/**
 * Create a new session profile
 * @param {string} sessionName - Session name
 * @param {Object} options - Creation options
 * @param {string} options.forkFrom - Session to copy from
 * @returns {Promise<Object>} Created session info
 */
export async function createSession(sessionName, options = {}) {
  await initSessionsDir();

  // Validate session name
  if (!sessionName || typeof sessionName !== 'string') {
    throw new Error('Session name is required and must be a string');
  }

  if (sessionName.includes('/') || sessionName.includes('\\') || sessionName.startsWith('.')) {
    throw new Error('Invalid session name: cannot contain path separators or start with dot');
  }

  const sessionPath = path.join(SESSIONS_BASE_DIR, sessionName);

  // Check if session already exists
  try {
    await fs.access(sessionPath);
    throw new Error(`Session '${sessionName}' already exists`);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }

  let forkedFrom = null;

  if (options.forkFrom) {
    // Copy from existing session
    const sourceSessionPath = path.join(SESSIONS_BASE_DIR, options.forkFrom);

    try {
      await fs.access(sourceSessionPath);
    } catch (error) {
      throw new Error(`Source session '${options.forkFrom}' does not exist`);
    }

    console.log(`Forking session '${sessionName}' from '${options.forkFrom}'...`);

    // Use cp command for efficient copying
    try {
      await execAsync(`cp -r "${sourceSessionPath}" "${sessionPath}"`);
      forkedFrom = options.forkFrom;
      console.log(`✓ Session '${sessionName}' forked successfully`);
    } catch (error) {
      console.error(`Failed to fork session:`, error);
      throw new Error(`Failed to copy session data: ${error.message}`);
    }
  } else {
    // Create empty session directory
    await fs.mkdir(sessionPath, { recursive: true });
    console.log(`✓ Session '${sessionName}' created`);
  }

  const size = await getDirectorySize(sessionPath);
  const created = await getCreationTime(sessionPath);

  return {
    name: sessionName,
    path: sessionPath,
    size,
    created,
    forkedFrom,
    isDefault: false,
    inUse: false
  };
}

/**
 * Delete a session profile
 * @param {string} sessionName - Session name
 * @param {Object} options - Deletion options
 * @param {boolean} options.force - Force delete even if in use
 * @returns {Promise<Object>} Deletion result
 */
export async function deleteSession(sessionName, options = {}) {
  await initSessionsDir();

  const sessionPath = path.join(SESSIONS_BASE_DIR, sessionName);

  // Check if session exists
  try {
    await fs.access(sessionPath);
  } catch (error) {
    throw new Error(`Session '${sessionName}' does not exist`);
  }

  // Check if session is in use
  const inUseBy = await getSessionUsage(sessionName);
  if (inUseBy.length > 0 && !options.force) {
    throw new Error(
      `Session '${sessionName}' is in use by browsers: ${inUseBy.join(', ')}. ` +
      `Use force=true to delete anyway.`
    );
  }

  // Check if it's the default session
  const defaultSession = await getDefaultSession();
  const wasDefault = sessionName === defaultSession;

  // Delete the directory
  await fs.rm(sessionPath, { recursive: true, force: true });

  // Clear default if this was the default session
  if (wasDefault) {
    try {
      await fs.unlink(DEFAULT_SESSION_FILE);
    } catch (error) {
      // Ignore if file doesn't exist
    }
  }

  return {
    message: `Session '${sessionName}' deleted successfully`,
    wasDefault,
    wasInUse: inUseBy.length > 0,
    affectedBrowsers: inUseBy
  };
}

/**
 * Rename a session profile
 * @param {string} oldName - Current session name
 * @param {string} newName - New session name
 * @returns {Promise<Object>} Rename result
 */
export async function renameSession(oldName, newName) {
  await initSessionsDir();

  // Validate new name
  if (!newName || typeof newName !== 'string') {
    throw new Error('New session name is required and must be a string');
  }

  if (newName.includes('/') || newName.includes('\\') || newName.startsWith('.')) {
    throw new Error('Invalid session name: cannot contain path separators or start with dot');
  }

  const oldPath = path.join(SESSIONS_BASE_DIR, oldName);
  const newPath = path.join(SESSIONS_BASE_DIR, newName);

  // Check if old session exists
  try {
    await fs.access(oldPath);
  } catch (error) {
    throw new Error(`Session '${oldName}' does not exist`);
  }

  // Check if new name is already taken
  try {
    await fs.access(newPath);
    throw new Error(`Session '${newName}' already exists`);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }

  // Check if session is in use
  const inUseBy = await getSessionUsage(oldName);
  if (inUseBy.length > 0) {
    throw new Error(
      `Cannot rename session '${oldName}' because it's in use by browsers: ${inUseBy.join(', ')}. ` +
      `Close these browsers first.`
    );
  }

  // Rename the directory
  await fs.rename(oldPath, newPath);

  // Update default session file if this was the default
  const defaultSession = await getDefaultSession();
  if (defaultSession === oldName) {
    await setDefaultSession(newName);
  }

  return {
    message: `Session renamed from '${oldName}' to '${newName}'`,
    oldName,
    newName,
    path: newPath
  };
}

/**
 * Get session path for a given session name
 * @param {string} sessionName - Session name
 * @returns {string} Full path to session directory
 */
export function getSessionPath(sessionName) {
  return path.join(SESSIONS_BASE_DIR, sessionName);
}

export default {
  listSessions,
  getSession,
  createSession,
  deleteSession,
  renameSession,
  getDefaultSession,
  setDefaultSession,
  getSessionPath
};
