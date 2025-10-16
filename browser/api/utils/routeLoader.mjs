/**
 * Auto-discovery Route Loader
 * Automatically discovers and mounts routes based on folder structure
 *
 * File naming conventions:
 * - Files in a directory are routes for that path
 * - :param folders represent route parameters
 * - HTTP method is determined by export or filename
 *
 * Examples:
 *   routes/browsers/create.mjs → POST /browsers
 *   routes/browsers/list.mjs → GET /browsers
 *   routes/browsers/:browserId/get.mjs → GET /browsers/:browserId
 *   routes/browsers/:browserId/navigate.mjs → POST /browsers/:browserId/navigate
 *   routes/browsers/:browserId/scroll/down.mjs → POST /browsers/:browserId/scroll/down
 */

import { Router } from 'express';
import { readdir, stat } from 'fs/promises';
import { join, relative, sep, basename, extname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

/**
 * Load all routes from a directory recursively
 * @param {string} routesDir - Root routes directory
 * @returns {Promise<Router>} Express router with all routes mounted
 */
export async function loadRoutes(routesDir) {
  const router = Router();
  await discoverRoutes(routesDir, routesDir, router);
  return router;
}

/**
 * Recursively discover and mount routes
 * @param {string} rootDir - Root routes directory
 * @param {string} currentDir - Current directory being scanned
 * @param {Router} router - Express router to mount routes on
 * @param {string} basePath - Base path for current directory
 */
async function discoverRoutes(rootDir, currentDir, router, basePath = '') {
  const entries = await readdir(currentDir, { withFileTypes: true });

  // Separate files and directories
  const files = entries.filter(e => e.isFile() && e.name.endsWith('.mjs'));
  const dirs = entries.filter(e => e.isDirectory());

  // Process route files in current directory
  for (const file of files) {
    const filePath = join(currentDir, file.name);
    const fileName = basename(file.name, '.mjs');

    // Skip index files - they're not routes
    if (fileName === 'index') continue;

    await loadRouteFile(filePath, router, basePath, fileName);
  }

  // Recursively process subdirectories
  for (const dir of dirs) {
    const dirPath = join(currentDir, dir.name);
    const newBasePath = basePath + '/' + dir.name;

    await discoverRoutes(rootDir, dirPath, router, newBasePath);
  }
}

/**
 * Load a single route file and mount it
 * @param {string} filePath - Path to route file
 * @param {Router} router - Express router
 * @param {string} basePath - Base path for this route
 * @param {string} fileName - Name of the file (without extension)
 */
async function loadRouteFile(filePath, router, basePath, fileName) {
  try {
    const routeModule = await import('file://' + filePath);

    // Route module should export: { method, handler, path? }
    // or default export: { method, handler, path? }
    const routeConfig = routeModule.default || routeModule;

    if (!routeConfig.handler || !routeConfig.method) {
      console.warn(`⚠️  Route file ${filePath} missing required exports (handler, method)`);
      return;
    }

    // Determine the route path
    let routePath;

    if (routeConfig.path !== undefined) {
      // Explicit path specified
      routePath = basePath + routeConfig.path;
    } else {
      // Infer path from filename
      // Special cases:
      // - create.mjs, list.mjs, deleteAll.mjs → mounted at base path
      // - All others → mounted at base path + /filename
      const collectionRoutes = ['create', 'list', 'deleteAll'];
      const resourceRoutes = ['get', 'delete', 'update'];

      if (collectionRoutes.includes(fileName) || resourceRoutes.includes(fileName)) {
        routePath = basePath || '/';
      } else {
        routePath = basePath + '/' + fileName;
      }
    }

    // Normalize path
    routePath = routePath.replace(/\/+/g, '/');
    if (routePath.length > 1 && routePath.endsWith('/')) {
      routePath = routePath.slice(0, -1);
    }

    // Get HTTP method (lowercase)
    const method = routeConfig.method.toLowerCase();

    // Validate method
    const validMethods = ['get', 'post', 'put', 'patch', 'delete'];
    if (!validMethods.includes(method)) {
      console.warn(`⚠️  Invalid HTTP method "${method}" in ${filePath}`);
      return;
    }

    // Mount the route
    router[method](routePath, routeConfig.handler);

    console.log(`✓ ${method.toUpperCase().padEnd(6)} ${routePath.padEnd(50)} ← ${relative(process.cwd(), filePath)}`);

  } catch (error) {
    console.error(`✗ Failed to load route ${filePath}:`, error.message);
  }
}

/**
 * Alternative: Load routes with manual routing (for param-based routers)
 * This creates nested routers for each directory level
 */
export async function loadRoutesNested(routesDir) {
  const router = Router({ mergeParams: true });
  await mountDirectoryRoutes(routesDir, routesDir, router);
  return router;
}

/**
 * Mount routes from a directory with nested routers
 */
async function mountDirectoryRoutes(rootDir, currentDir, parentRouter) {
  const entries = await readdir(currentDir, { withFileTypes: true });

  const files = entries.filter(e => e.isFile() && e.name.endsWith('.mjs'));
  const dirs = entries.filter(e => e.isDirectory());

  // Load route files in current directory
  for (const file of files) {
    const filePath = join(currentDir, file.name);
    const fileName = basename(file.name, '.mjs');

    if (fileName === 'index') continue;

    await loadRouteFile(filePath, parentRouter, '', fileName);
  }

  // Process subdirectories - create nested routers
  for (const dir of dirs) {
    const dirPath = join(currentDir, dir.name);
    const nestedRouter = Router({ mergeParams: true });

    // Recursively load routes for this directory
    await mountDirectoryRoutes(rootDir, dirPath, nestedRouter);

    // Mount the nested router
    const mountPath = '/' + dir.name;
    parentRouter.use(mountPath, nestedRouter);

    console.log(`📁 Mounted router at ${mountPath}`);
  }
}

export default {
  loadRoutes,
  loadRoutesNested
};
