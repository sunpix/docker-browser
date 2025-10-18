/**
 * Browser Configuration
 * Centralized browser settings and connection options
 */

import { readdirSync, existsSync } from 'fs';
import { join } from 'path';

// Function to get all extensions from the extensions directory
function getExtensionsPath() {
  const extensionsDir = '/home/user/extensions';
  if (!existsSync(extensionsDir)) return '';
  
  try {
    const extensions = readdirSync(extensionsDir, { withFileTypes: true })
      .filter(dirent => dirent.isDirectory())
      .map(dirent => join(extensionsDir, dirent.name))
      .filter(path => existsSync(join(path, 'manifest.json')));
    
    return extensions.join(',');
  } catch (error) {
    console.warn('Failed to read extensions directory:', error);
    return '';
  }
}

export const BROWSER_CONFIG = {
  headless: process.env.BROWSER_HEADLESS === 'true',
  customConfig: {
    userDataDir: "/home/user/.config/chromium",
    chromePath: "/usr/bin/brave-browser",
  },
  turnstile: false,
  connectOption: {
    defaultViewport: null,  // Disable viewport to allow browser to use full screen
  },
  args: [
    '--start-maximized',
    // GPU configuration - enable hardware acceleration to avoid SwiftShader
    '--disable-software-rasterizer',
    '--use-gl=egl',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--enable-accelerated-2d-canvas',
    '--disable-dev-shm-usage',
    // Media devices - add fake devices to appear more like a real browser
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    ...(getExtensionsPath() ? [`--load-extension=${getExtensionsPath()}`] : []),
    `--timezone=${process.env.TZ || 'Europe/Amsterdam'}`,
    '--exclude-switches=enable-automation',
    '--disable-features=VizDisplayCompositor',
    '--disable-features=' +
      [
        'Translate',
        'OptimizationHints',
        'MediaRouter',
        'DialMediaRouteProvider',
        'CalculateNativeWinOcclusion',
        'InterestFeedContentSuggestions',
        'CertificateTransparencyComponentUpdater',
        'AutofillServerCommunication',
        'PrivacySandboxSettings4',
      ].join(','),
    '--disable-component-extensions-with-background-pages',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-client-side-phishing-detection',
    '--disable-sync',
    '--metrics-recording-only',
    '--disable-default-apps',
    '--mute-audio',
    '--no-default-browser-check',
    '--no-first-run',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-ipc-flooding-protection',
    '--password-store=basic',
    '--use-mock-keychain',
    '--force-fieldtrials=*BackgroundTracing/default/',
    '--disable-hang-monitor',
    '--disable-prompt-on-repost',
    '--disable-domain-reliability',
    '--propagate-iph-for-testing',
  ],
  disableXvfb: true,
  ignoreAllFlags: true,
};

export const API_CONFIG = {
  port: parseInt(process.env.API_PORT) || 3000,
  inactivityTimeout: (parseInt(process.env.TAB_INACTIVITY_TIMEOUT) || 300) * 1000, // Convert seconds to milliseconds
  maxTabs: parseInt(process.env.MAX_TABS) || 10,
};