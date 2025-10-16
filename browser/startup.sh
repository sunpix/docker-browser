#!/bin/bash

# echo "Ensuring /tmp/.X11-unix is correctly owned..."
# sudo mkdir -p /tmp/.X11-unix
# sudo chown root:root /tmp/.X11-unix
# sudo chmod 1777 /tmp/.X11-unix

echo "Ensuring no stale Xvfb lock file exists..."
rm -f /tmp/.X99-lock

# Conditionally start VNC display server
if [ "${START_VNC:-true}" = "true" ]; then
    echo "Starting Xvfb (virtual display)..."
    # Use environment variables for screen size, fallback to 1920x1080 if not set
    SCREEN_WIDTH=${SCREEN_WIDTH:-1920}
    SCREEN_HEIGHT=${SCREEN_HEIGHT:-1080}
    echo "Setting Xvfb screen size to ${SCREEN_WIDTH}x${SCREEN_HEIGHT}"
    # Start Xvfb with randr extension enabled for dynamic resizing
    Xvfb :99 -screen 0 ${SCREEN_WIDTH}x${SCREEN_HEIGHT}x24 +extension RANDR &

    sleep 2  # Give Xvfb time to start

    export DISPLAY=:99  # Ensure Puppeteer knows which display to use
    echo "DISPLAY is set to $DISPLAY"

    echo "Starting Openbox (lightweight window manager)..."
    openbox-session &

    echo "Starting x11vnc (VNC server)..."
    # autocutsel -fork &
    x11vnc -display :99 -forever -shared -rfbport 5900 -nopw -bg &
else
    echo "VNC services disabled (START_VNC=false)"
fi

# Conditionally start noVNC
if [ "${START_NO_VNC:-true}" = "true" ]; then
    echo "Starting noVNC (browser-based VNC)..."
    websockify --web /usr/share/novnc 8080 localhost:5900 &
else
    echo "noVNC disabled (START_NO_VNC=false)"
fi

echo "Removing old Chromium profile locks..."
rm -rf /home/user/.config/chromium/SingletonLock
rm -rf /home/user/.config/chromium/Singleton*

mkdir -p /home/user/.config/chromium/

# Conditionally start API server
if [ "${START_API:-true}" = "true" ]; then
    echo "Starting Puppeteer API with hot-reload..."
    cd /home/user/browser/api

    # Export search-related environment variables explicitly
    export SEARCH_ENGINES="${SEARCH_ENGINES}"
    export DEFAULT_SEARCH_ENGINE="${DEFAULT_SEARCH_ENGINE}"
    export SEARCH_ENGINE_GOOGLE="${SEARCH_ENGINE_GOOGLE}"
    export SEARCH_ENGINE_DUCKDUCKGO="${SEARCH_ENGINE_DUCKDUCKGO}"
    export SEARCH_ENGINE_BING="${SEARCH_ENGINE_BING}"

    npm install

    # Use dev mode for hot-reloading (NODE_ENV can override)
    if [ "${NODE_ENV}" = "production" ]; then
        echo "Running in production mode (no hot-reload)"
        npm run start &
    else
        echo "Running in development mode (hot-reload enabled)"
        npm run dev &
    fi

    API_PID=$!
else
    echo "API server disabled (START_API=false)"
fi

# Conditionally start MCP Remote server
if [ "${START_MCP:-false}" = "true" ]; then
    echo "Starting MCP Remote Server..."
    cd /home/user/browser/mcp
    npm install
    npm run start:remote &
    MCP_PID=$!
else
    echo "MCP Remote Server disabled (START_MCP=false)"
fi

# Display started services and their URLs
echo ""
echo "====================================="
echo "🚀 Browser Automation Stack Started"
echo "====================================="

SERVICES_STARTED=false

if [ "${START_VNC:-true}" = "true" ]; then
    echo "🖥️  VNC Server: Running on internal port 5900"
    SERVICES_STARTED=true
fi

if [ "${START_NO_VNC:-true}" = "true" ]; then
    echo "🌐 noVNC Web Interface: ${NOVNC_URL:-http://localhost:9940}"
    SERVICES_STARTED=true
fi

if [ "${START_API:-true}" = "true" ]; then
    echo "🤖 Puppeteer API: ${API_URL:-http://localhost:9941}"
    SERVICES_STARTED=true
fi

if [ "${START_MCP:-false}" = "true" ]; then
    echo "🔗 MCP Remote Server: ${MCP_URL:-http://localhost:9942}"
    echo "   SSE Endpoint: ${MCP_URL:-http://localhost:9942}/mcp/sse"
    SERVICES_STARTED=true
fi

if [ "$SERVICES_STARTED" = "false" ]; then
    echo "⚠️  No services started (all START_* flags are false)"
else
    echo ""
    echo "📝 Use './app.sh health' to check service status"
    echo "📊 Use './app.sh logs' to view logs"
fi

echo "====================================="
echo ""

# Wait for all background processes
wait