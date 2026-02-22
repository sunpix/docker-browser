#!/bin/bash

# FrontBrowser v3 — Per-tenant browser isolation
# Xvfb, openbox, x11vnc, and browser are now spawned on-demand per tenant by the Node.js server.
# This script only starts the Node.js server.

echo ""
echo "====================================="
echo "  FrontBrowser v3 — CDP Remote Access"
echo "  Per-tenant browser isolation"
echo "====================================="
echo ""

# Conditionally start CDP server
if [ "${START_SERVER:-true}" = "true" ]; then
    echo "Starting FrontBrowser v3 server..."
    echo "(Browsers spawn on-demand per API key / tenant)"
    echo ""
    cd /home/user/browser/server

    # Install/sync deps in the container (native modules need container's glibc)
    # Seed from pre-built image layer if node_modules volume is empty
    if [ ! -d "node_modules/better-sqlite3" ]; then
        echo "Seeding node_modules from image cache..."
        cp -a /opt/server-deps/node_modules/. node_modules/
    fi
    npm install --legacy-peer-deps --prefer-offline 2>/dev/null

    if [ "${NODE_ENV}" = "production" ]; then
        echo "Running in production mode"
        npm run start &
    else
        echo "Running in development mode (hot-reload)"
        npm run dev &
    fi

    SERVER_PID=$!
else
    echo "Server disabled (START_SERVER=false)"
fi

echo ""
echo "  CDP Proxy: ${API_URL:-http://localhost:9941}"
echo "  Dashboard: ${API_URL:-http://localhost:9941}/"
echo ""
echo "  Connect with Playwright:"
echo "    chromium.connectOverCDP('${API_URL:-http://localhost:9941}?apiKey=...')"
echo ""
echo "====================================="
echo ""

wait
