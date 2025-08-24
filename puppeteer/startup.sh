#!/bin/bash

# echo "Ensuring /tmp/.X11-unix is correctly owned..."
# sudo mkdir -p /tmp/.X11-unix
# sudo chown root:root /tmp/.X11-unix
# sudo chmod 1777 /tmp/.X11-unix

echo "Ensuring no stale Xvfb lock file exists..."
rm -f /tmp/.X99-lock

echo "Starting Xvfb (virtual display)..."
# Use environment variables for screen size, fallback to 1920x1080 if not set
SCREEN_WIDTH=${BROWSER_WINDOW_WIDTH:-1920}
SCREEN_HEIGHT=${BROWSER_WINDOW_HEIGHT:-1080}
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

echo "Starting noVNC (browser-based VNC)..."
websockify --web /usr/share/novnc 8080 localhost:5900 &

echo "Removing old Chromium profile locks..."
rm -rf /home/user/.config/chromium/SingletonLock
rm -rf /home/user/.config/chromium/Singleton*

mkdir -p /home/user/.config/chromium/

echo "Running Puppeteer..."
cd /home/user/app/src 

# Export search-related environment variables explicitly
export SEARCH_ENGINES="${SEARCH_ENGINES}"
export DEFAULT_SEARCH_ENGINE="${DEFAULT_SEARCH_ENGINE}"
export SEARCH_ENGINE_GOOGLE="${SEARCH_ENGINE_GOOGLE}"
export SEARCH_ENGINE_DUCKDUCKGO="${SEARCH_ENGINE_DUCKDUCKGO}"
export SEARCH_ENGINE_BING="${SEARCH_ENGINE_BING}"

npm install
npm run start