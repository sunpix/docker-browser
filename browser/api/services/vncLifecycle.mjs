/**
 * VNC Lifecycle Manager
 * Manages x11vnc and websockify processes for individual browsers
 * Each browser gets its own Xvfb display for complete isolation
 */

import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import { allocatePorts, releasePorts } from './portAllocator.mjs';

const execAsync = promisify(exec);

// Track active VNC sessions
const vncSessions = new Map(); // browserId → { vncPid, websockifyPid, vncPort, noVncPort, displayNumber, xvfbPid }

// Track next available display number (start from 100)
let nextDisplayNumber = 100;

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
 * Verify that Xvfb is ready by checking with xdpyinfo
 * @param {number} displayNumber - Display number to check
 * @returns {Promise<boolean>}
 */
async function waitForXvfbReady(displayNumber, maxAttempts = 20) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      await execAsync(`DISPLAY=:${displayNumber} xdpyinfo > /dev/null 2>&1`);
      return true;
    } catch (err) {
      // Xvfb not ready yet
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  return false;
}

/**
 * Clean up stale X11 lock files
 * @param {number} displayNumber - Display number to clean
 */
async function cleanupDisplayLocks(displayNumber) {
  try {
    await execAsync(`rm -f /tmp/.X${displayNumber}-lock /tmp/.X11-unix/X${displayNumber} 2>/dev/null || true`);
  } catch (err) {
    // Ignore errors
  }
}

/**
 * Start VNC session for a browser
 * Creates dedicated Xvfb display for complete isolation
 * @param {string} browserId - Browser identifier
 * @returns {Promise<{ vncUrl: string, vncPort: number, noVncPort: number, displayNumber: number }>}
 */
export async function startVncSession(browserId) {
  if (vncSessions.has(browserId)) {
    throw new Error(`VNC session already exists for browser ${browserId}`);
  }

  try {
    // Allocate display number
    const displayNumber = nextDisplayNumber++;
    console.log(`✓ Allocated display :${displayNumber} for browser ${browserId}`);

    // Clean up any stale lock files from previous sessions
    await cleanupDisplayLocks(displayNumber);

    // Start Xvfb for this display
    console.log(`Starting Xvfb on display :${displayNumber}...`);
    const xvfbProcess = spawn('Xvfb', [
      `:${displayNumber}`,
      '-screen', '0', '1920x1080x24',
      '-ac',
      '+extension', 'GLX',
      '+render',
      '-noreset'
    ], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Wait for Xvfb to be ready (verify with xdpyinfo)
    const xvfbReady = await waitForXvfbReady(displayNumber);

    if (!xvfbReady || xvfbProcess.exitCode !== null) {
      if (xvfbProcess.exitCode === null) {
        xvfbProcess.kill();
      }
      throw new Error(`Xvfb failed to start or become ready on display :${displayNumber}`);
    }

    console.log(`✓ Xvfb started for ${browserId} on :${displayNumber} (PID: ${xvfbProcess.pid})`);

    // Allocate ports
    const { vncPort, noVncPort } = allocatePorts(browserId);

    // Start x11vnc for the entire display
    console.log(`Starting x11vnc for display :${displayNumber} on port ${vncPort}...`);

    let x11vncError = '';
    let x11vncOutput = '';
    const x11vncProcess = spawn('x11vnc', [
      '-display', `:${displayNumber}`,
      '-rfbport', vncPort.toString(),
      '-shared',
      '-forever',
      '-nopw',
      '-noxdamage',
      '-nowf'
    ], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Capture stderr and stdout for error logging
    x11vncProcess.stderr.on('data', (data) => {
      const text = data.toString();
      x11vncError += text;
      // Log in real-time for debugging
      if (text.includes('error') || text.includes('failed')) {
        console.error(`x11vnc stderr: ${text.trim()}`);
      }
    });

    x11vncProcess.stdout.on('data', (data) => {
      x11vncOutput += data.toString();
    });

    // Wait longer and verify x11vnc is listening on the port
    let vncReady = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));

      // Check if process has exited
      if (x11vncProcess.exitCode !== null) {
        console.error(`x11vnc stdout: ${x11vncOutput}`);
        console.error(`x11vnc stderr: ${x11vncError}`);
        xvfbProcess.kill(); // Clean up Xvfb
        throw new Error(`x11vnc failed to start (exit code: ${x11vncProcess.exitCode}). Check logs above for details.`);
      }

      // Check if x11vnc is listening on the port
      try {
        const { stdout } = await execAsync(`netstat -tuln | grep :${vncPort} || ss -tuln | grep :${vncPort} || true`);
        if (stdout.includes(`:${vncPort}`)) {
          vncReady = true;
          console.log(`✓ x11vnc is listening on port ${vncPort}`);
          break;
        }
      } catch (err) {
        // Continue waiting
      }
    }

    if (!vncReady) {
      console.error(`x11vnc stdout: ${x11vncOutput}`);
      console.error(`x11vnc stderr: ${x11vncError}`);
      x11vncProcess.kill();
      xvfbProcess.kill();
      throw new Error(`x11vnc did not start listening on port ${vncPort} within timeout period`);
    }

    console.log(`✓ x11vnc started for ${browserId} (PID: ${x11vncProcess.pid})`);

    // Start websockify for this VNC session
    console.log(`Starting websockify on port ${noVncPort} → VNC ${vncPort}...`);

    let websockifyError = '';
    let websockifyOutput = '';
    const websockifyProcess = spawn('websockify', [
      '--web', '/usr/share/novnc',
      noVncPort.toString(),
      `localhost:${vncPort}`
    ], {
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    // Capture stderr and stdout for error logging
    websockifyProcess.stderr.on('data', (data) => {
      const text = data.toString();
      websockifyError += text;
    });

    websockifyProcess.stdout.on('data', (data) => {
      websockifyOutput += data.toString();
    });

    // Wait longer and verify websockify is ready
    let websockifyReady = false;
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));

      if (websockifyProcess.exitCode !== null) {
        // If websockify failed, kill x11vnc and Xvfb
        x11vncProcess.kill();
        xvfbProcess.kill();
        console.error(`websockify stdout: ${websockifyOutput}`);
        console.error(`websockify stderr: ${websockifyError}`);
        throw new Error(`websockify failed to start (exit code: ${websockifyProcess.exitCode}). Check logs above for details.`);
      }

      // Check if websockify is listening on the port
      try {
        const { stdout } = await execAsync(`netstat -tuln | grep :${noVncPort} || ss -tuln | grep :${noVncPort} || true`);
        if (stdout.includes(`:${noVncPort}`)) {
          websockifyReady = true;
          console.log(`✓ websockify is listening on port ${noVncPort}`);
          break;
        }
      } catch (err) {
        // Continue waiting
      }
    }

    if (!websockifyReady) {
      x11vncProcess.kill();
      xvfbProcess.kill();
      console.error(`websockify stdout: ${websockifyOutput}`);
      console.error(`websockify stderr: ${websockifyError}`);
      throw new Error(`websockify did not start listening on port ${noVncPort} within timeout period`);
    }

    console.log(`✓ websockify started for ${browserId} (PID: ${websockifyProcess.pid})`);

    // Store session info
    const session = {
      vncPid: x11vncProcess.pid,
      websockifyPid: websockifyProcess.pid,
      xvfbPid: xvfbProcess.pid,
      vncPort,
      noVncPort,
      displayNumber,
      x11vncProcess,
      websockifyProcess,
      xvfbProcess
    };

    vncSessions.set(browserId, session);

    // Handle process exits
    x11vncProcess.on('exit', (code) => {
      console.log(`x11vnc for ${browserId} exited with code ${code}`);
    });

    websockifyProcess.on('exit', (code) => {
      console.log(`websockify for ${browserId} exited with code ${code}`);
    });

    xvfbProcess.on('exit', (code) => {
      console.log(`Xvfb for ${browserId} exited with code ${code}`);
    });

    return {
      vncUrl: `http://localhost:9950/vnc/${browserId}`,
      vncPort,
      noVncPort,
      displayNumber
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

    // Kill Xvfb
    if (session.xvfbProcess && !session.xvfbProcess.killed) {
      session.xvfbProcess.kill('SIGTERM');
      console.log(`✓ Killed Xvfb display :${session.displayNumber} (PID: ${session.xvfbPid})`);
    }

    // Wait a bit for processes to terminate gracefully
    await new Promise(resolve => setTimeout(resolve, 500));

    // Clean up display lock files
    await cleanupDisplayLocks(session.displayNumber);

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
      if (session.xvfbPid) {
        await execAsync(`kill -9 ${session.xvfbPid} 2>/dev/null || true`);
      }
    } catch (killError) {
      console.error('Error force-killing processes:', killError);
    }

    // Always cleanup display locks and ports
    if (session.displayNumber) {
      await cleanupDisplayLocks(session.displayNumber);
    }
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
    displayNumber: session.displayNumber,
    vncPid: session.vncPid,
    websockifyPid: session.websockifyPid,
    xvfbPid: session.xvfbPid,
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
