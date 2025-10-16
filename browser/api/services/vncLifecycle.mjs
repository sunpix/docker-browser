/**
 * VNC Lifecycle Manager
 * Manages x11vnc and websockify processes for individual browsers
 */

import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import { allocatePorts, releasePorts } from './portAllocator.mjs';

const execAsync = promisify(exec);

// Track active VNC sessions
const vncSessions = new Map(); // browserId → { vncPid, websockifyPid, vncPort, noVncPort, windowId }

/**
 * Get window ID for a Puppeteer browser instance
 * @param {Browser} browser - Puppeteer browser instance
 * @returns {Promise<string>} Window ID
 */
async function getWindowId(browser) {
  try {
    const pages = await browser.pages();
    if (pages.length === 0) {
      throw new Error('No pages found in browser');
    }

    // Get the browser process PID
    const browserProcess = browser.process();
    if (!browserProcess) {
      throw new Error('Browser process not found');
    }

    const pid = browserProcess.pid;

    // Retry logic - window might not be ready immediately
    // Search by class name since PID search doesn't work reliably
    let windowId = null;
    let attempts = 0;
    const maxAttempts = 10;

    while (!windowId && attempts < maxAttempts) {
      try {
        // Try multiple class names
        const classNames = ['brave', 'Brave-browser', 'chrome', 'Chrome', 'chromium', 'Chromium'];
        let found = false;

        for (const className of classNames) {
          try {
            const { stdout } = await execAsync(`DISPLAY=:99 xdotool search --class "${className}" 2>/dev/null`);
            const windowIds = stdout.trim().split('\n').filter(id => id);

            if (windowIds.length > 0) {
              // Get the last window (most recently created)
              windowId = windowIds[windowIds.length - 1];
              console.log(`✓ Found window ID ${windowId} for browser ${browserId} (${windowIds.length} ${className} windows, attempt ${attempts + 1})`);
              found = true;
              break;
            }
          } catch (err) {
            // Try next class name
            continue;
          }
        }

        if (found) break;
      } catch (err) {
        // Ignore errors during retry
      }

      attempts++;
      if (!windowId && attempts < maxAttempts) {
        console.log(`Waiting for window to appear (attempt ${attempts}/${maxAttempts})...`);
        await new Promise(resolve => setTimeout(resolve, 500)); // Wait 500ms
      }
    }

    if (!windowId) {
      throw new Error(`No browser window found after ${maxAttempts} attempts`);
    }

    return windowId;
  } catch (error) {
    console.error('Error getting window ID:', error);
    throw new Error(`Failed to get window ID: ${error.message}`);
  }
}

/**
 * Start VNC session for a browser window
 * @param {string} browserId - Browser identifier
 * @param {Browser} browser - Puppeteer browser instance
 * @returns {Promise<{ vncUrl: string, vncPort: number, noVncPort: number, windowId: string }>}
 */
export async function startVncSession(browserId, browser) {
  if (vncSessions.has(browserId)) {
    throw new Error(`VNC session already exists for browser ${browserId}`);
  }

  try {
    // Get window ID
    const windowId = await getWindowId(browser);
    console.log(`✓ Found window ID ${windowId} for browser ${browserId}`);

    // Allocate ports
    const { vncPort, noVncPort } = allocatePorts(browserId);

    // Start x11vnc for this specific window
    console.log(`Starting x11vnc for window ${windowId} on port ${vncPort}...`);
    const x11vncProcess = spawn('x11vnc', [
      '-id', windowId,
      '-rfbport', vncPort.toString(),
      '-shared',
      '-forever',
      '-nopw',
      '-display', ':99'
    ], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Wait a bit for x11vnc to start
    await new Promise(resolve => setTimeout(resolve, 500));

    if (x11vncProcess.exitCode !== null) {
      throw new Error('x11vnc failed to start');
    }

    console.log(`✓ x11vnc started for ${browserId} (PID: ${x11vncProcess.pid})`);

    // Start websockify for this VNC session
    console.log(`Starting websockify on port ${noVncPort} → VNC ${vncPort}...`);
    const websockifyProcess = spawn('websockify', [
      '--web', '/usr/share/novnc',
      noVncPort.toString(),
      `localhost:${vncPort}`
    ], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Wait a bit for websockify to start
    await new Promise(resolve => setTimeout(resolve, 500));

    if (websockifyProcess.exitCode !== null) {
      // If websockify failed, kill x11vnc
      x11vncProcess.kill();
      throw new Error('websockify failed to start');
    }

    console.log(`✓ websockify started for ${browserId} (PID: ${websockifyProcess.pid})`);

    // Store session info
    const session = {
      vncPid: x11vncProcess.pid,
      websockifyPid: websockifyProcess.pid,
      vncPort,
      noVncPort,
      windowId,
      x11vncProcess,
      websockifyProcess
    };

    vncSessions.set(browserId, session);

    // Handle process exits
    x11vncProcess.on('exit', (code) => {
      console.log(`x11vnc for ${browserId} exited with code ${code}`);
    });

    websockifyProcess.on('exit', (code) => {
      console.log(`websockify for ${browserId} exited with code ${code}`);
    });

    return {
      vncUrl: `http://localhost:9950/vnc/${browserId}`,
      vncPort,
      noVncPort,
      windowId
    };

  } catch (error) {
    // Cleanup on error
    console.error(`Failed to start VNC session for ${browserId}:`, error);
    releasePorts(browserId);
    throw error;
  }
}

/**
 * Stop VNC session for a browser
 * @param {string} browserId - Browser identifier
 */
export async function stopVncSession(browserId) {
  const session = vncSessions.get(browserId);

  if (!session) {
    console.warn(`No VNC session found for browser ${browserId}`);
    return;
  }

  console.log(`Stopping VNC session for ${browserId}...`);

  try {
    // Kill x11vnc
    if (session.x11vncProcess && !session.x11vncProcess.killed) {
      session.x11vncProcess.kill('SIGTERM');
      console.log(`✓ Killed x11vnc (PID: ${session.vncPid})`);
    }

    // Kill websockify
    if (session.websockifyProcess && !session.websockifyProcess.killed) {
      session.websockifyProcess.kill('SIGTERM');
      console.log(`✓ Killed websockify (PID: ${session.websockifyPid})`);
    }

    // Release ports
    releasePorts(browserId);

    // Remove session
    vncSessions.delete(browserId);

    console.log(`✓ VNC session stopped for ${browserId}`);

  } catch (error) {
    console.error(`Error stopping VNC session for ${browserId}:`, error);

    // Try harder to clean up
    try {
      if (session.vncPid) {
        await execAsync(`kill -9 ${session.vncPid} 2>/dev/null || true`);
      }
      if (session.websockifyPid) {
        await execAsync(`kill -9 ${session.websockifyPid} 2>/dev/null || true`);
      }
    } catch (killError) {
      console.error('Error force-killing processes:', killError);
    }

    // Always cleanup
    releasePorts(browserId);
    vncSessions.delete(browserId);
  }
}

/**
 * Get VNC session info for a browser
 * @param {string} browserId - Browser identifier
 * @returns {object | null} Session info or null
 */
export function getVncSession(browserId) {
  const session = vncSessions.get(browserId);
  if (!session) {
    return null;
  }

  return {
    browserId,
    vncPort: session.vncPort,
    noVncPort: session.noVncPort,
    windowId: session.windowId,
    vncPid: session.vncPid,
    websockifyPid: session.websockifyPid,
    vncUrl: `http://localhost:9950/vnc/${browserId}`
  };
}

/**
 * List all active VNC sessions
 * @returns {Array<object>} List of active sessions
 */
export function listVncSessions() {
  return Array.from(vncSessions.keys()).map(browserId => getVncSession(browserId));
}

/**
 * Check if a browser has an active VNC session
 * @param {string} browserId - Browser identifier
 * @returns {boolean}
 */
export function hasVncSession(browserId) {
  return vncSessions.has(browserId);
}

/**
 * Stop all VNC sessions (cleanup on shutdown)
 */
export async function stopAllVncSessions() {
  console.log('Stopping all VNC sessions...');
  const browserIds = Array.from(vncSessions.keys());

  for (const browserId of browserIds) {
    await stopVncSession(browserId);
  }

  console.log('✓ All VNC sessions stopped');
}
