/**
 * Session Manager
 * Manages browser sessions with automatic tab creation and lifecycle
 */

import crypto from 'crypto';
import { BrowserTab } from '../models/BrowserTab.mjs';
import { API_CONFIG } from '../config/browser.mjs';
import { createNewPage, getBrowser } from './browserService.mjs';

// Session storage
const sessions = new Map();

/**
 * Generate a unique session ID
 */
export const generateSessionId = () => 'sess_' + crypto.randomBytes(12).toString('hex');

/**
 * Create a new session with automatic tab creation
 */
export const createSession = async (sessionId = null) => {
  const id = sessionId || generateSessionId();
  
  if (sessions.has(id)) {
    throw new Error(`Session ${id} already exists`);
  }

  // Clean up old sessions if at capacity
  await cleanupOldSessionsIfNeeded();

  // Create browser page
  const page = await createNewPage();
  
  const session = new BrowserTab(id, page, API_CONFIG.inactivityTimeout);
  sessions.set(id, session);
  
  console.log(`Session ${id} created`);
  return session;
};

/**
 * Get existing session or create new one
 */
export const getOrCreateSession = async (sessionId = null) => {
  if (sessionId && sessions.has(sessionId)) {
    const session = sessions.get(sessionId);
    
    // Check if session is still healthy
    const isHealthy = await session.isPageHealthy();
    if (!isHealthy) {
      console.log(`Session ${sessionId} is unhealthy, creating new one`);
      await removeSession(sessionId);
      return await createSession();
    }
    
    // Reset activity timer
    session.resetActivityTimer();
    return session;
  }
  
  return await createSession(sessionId);
};

/**
 * Get session by ID
 */
export const getSession = (sessionId) => sessions.get(sessionId);

/**
 * Check if session exists
 */
export const sessionExists = (sessionId) => sessions.has(sessionId);

/**
 * Remove session from storage
 */
export const removeSession = async (sessionId) => {
  const session = sessions.get(sessionId);
  if (session) {
    await session.cleanup();
    sessions.delete(sessionId);
    console.log(`Session ${sessionId} removed`);
    return session;
  }
  return null;
};

/**
 * Get all sessions
 */
export const getAllSessions = () => sessions;

/**
 * Clear all sessions
 */
export const clearAllSessions = async () => {
  for (const [sessionId, session] of sessions) {
    try {
      await session.cleanup();
    } catch (error) {
      console.error(`Error cleaning up session ${sessionId}:`, error);
    }
  }
  sessions.clear();
  console.log('All sessions cleared');
};

/**
 * Get the oldest session
 */
export const getOldestSession = () => {
  let oldestSession = null;
  let oldestTime = Date.now();
  
  for (const [sessionId, session] of sessions) {
    if (session.lastActivity < oldestTime) {
      oldestTime = session.lastActivity;
      oldestSession = session;
    }
  }
  
  return oldestSession;
};

/**
 * Cleanup old sessions when at capacity
 */
export const cleanupOldSessionsIfNeeded = async () => {
  if (sessions.size >= API_CONFIG.maxTabs) {
    const oldestSession = getOldestSession();
    if (oldestSession) {
      await removeSession(oldestSession.id);
    }
  }
};

/**
 * Execute a command in session context
 */
export const executeInSession = async (sessionId, commandFn) => {
  const session = await getOrCreateSession(sessionId);
  
  try {
    const result = await commandFn(session);
    session.resetActivityTimer(); // Reset timer after successful command
    return { sessionId: session.id, ...result };
  } catch (error) {
    // Don't reset timer on error, let session timeout if it's broken
    throw error;
  }
};

/**
 * Get session statistics
 */
export const getSessionStats = () => ({
  total: sessions.size,
  maxSessions: API_CONFIG.maxTabs,
  sessions: Array.from(sessions.entries()).map(([sessionId, session]) => session.getInfo())
});

/**
 * Cleanup expired sessions (can be called periodically)
 */
export const cleanupExpiredSessions = async () => {
  const now = Date.now();
  const expiredSessions = [];
  
  for (const [sessionId, session] of sessions) {
    const inactiveTime = now - session.lastActivity;
    if (inactiveTime > session.inactivityTimeout) {
      expiredSessions.push(sessionId);
    }
  }
  
  for (const sessionId of expiredSessions) {
    await removeSession(sessionId);
  }
  
  if (expiredSessions.length > 0) {
    console.log(`Cleaned up ${expiredSessions.length} expired sessions`);
  }
};

// Setup periodic cleanup
setInterval(cleanupExpiredSessions, 60000); // Run every minute