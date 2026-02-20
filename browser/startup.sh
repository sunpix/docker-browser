#!/bin/bash

echo "Ensuring no stale Xvfb lock file exists..."
rm -f /tmp/.X99-lock

# Conditionally start VNC display server
if [ "${START_VNC:-true}" = "true" ]; then
    echo "Starting Xvfb (virtual display)..."
    SCREEN_WIDTH=${SCREEN_WIDTH:-1920}
    SCREEN_HEIGHT=${SCREEN_HEIGHT:-1080}
    echo "Setting Xvfb screen size to ${SCREEN_WIDTH}x${SCREEN_HEIGHT}"
    Xvfb :99 -screen 0 ${SCREEN_WIDTH}x${SCREEN_HEIGHT}x24 +extension RANDR &

    sleep 2

    export DISPLAY=:99
    echo "DISPLAY is set to $DISPLAY"

    echo "Starting Openbox (lightweight window manager)..."
    openbox-session &

    echo "Starting x11vnc (VNC server)..."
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

echo "Removing old browser profile locks..."
rm -rf /home/user/.config/chromium/SingletonLock
rm -rf /home/user/.config/chromium/Singleton*
mkdir -p /home/user/.config/chromium/

# Conditionally start CDP server
if [ "${START_SERVER:-true}" = "true" ]; then
    echo "Starting FrontBrowser v3 server..."
    cd /home/user/browser/server
    npm install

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

# Display started services
echo ""
echo "====================================="
echo "  FrontBrowser v3 — CDP Remote Access"
echo "====================================="

SERVICES_STARTED=false

if [ "${START_VNC:-true}" = "true" ]; then
    echo "  VNC Server: port 5900"
    SERVICES_STARTED=true
fi

if [ "${START_NO_VNC:-true}" = "true" ]; then
    echo "  noVNC: ${NOVNC_URL:-http://localhost:9940}"
    SERVICES_STARTED=true
fi

if [ "${START_SERVER:-true}" = "true" ]; then
    echo "  CDP Proxy: ${API_URL:-http://localhost:9941}"
    echo "  Dashboard: ${API_URL:-http://localhost:9941}/"
    SERVICES_STARTED=true
fi

if [ "$SERVICES_STARTED" = "false" ]; then
    echo "  No services started"
else
    echo ""
    echo "  Connect with Playwright:"
    echo "    chromium.connectOverCDP('${API_URL:-http://localhost:9941}?apiKey=...')"
fi

echo "====================================="
echo ""

wait
