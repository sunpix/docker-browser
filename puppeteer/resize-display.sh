#!/bin/bash

# Resize X11 virtual display on the fly
# Usage: ./resize-display.sh WIDTH HEIGHT

WIDTH=${1:-1920}
HEIGHT=${2:-1080}

echo "Resizing virtual display to ${WIDTH}x${HEIGHT}..."

# Kill existing X11 processes
echo "Stopping X11 processes..."
pkill Xvfb || true
pkill openbox || true
pkill x11vnc || true
pkill websockify || true

# Wait for processes to stop
sleep 1

# Remove stale lock file
rm -f /tmp/.X99-lock

# Start Xvfb with new dimensions
echo "Starting Xvfb with ${WIDTH}x${HEIGHT}..."
Xvfb :99 -screen 0 ${WIDTH}x${HEIGHT}x24 +extension RANDR &
sleep 2

# Set display
export DISPLAY=:99

# Start window manager
echo "Starting Openbox..."
openbox-session &
sleep 1

# Start VNC server
echo "Starting x11vnc..."
x11vnc -display :99 -forever -shared -rfbport $VNC_PORT -nopw -bg &
sleep 1

# Start noVNC websocket proxy
echo "Starting noVNC..."
websockify --web /usr/share/novnc $NOVNC_PORT localhost:$VNC_PORT &
sleep 1

# Update environment variables
export BROWSER_WINDOW_WIDTH=$WIDTH
export BROWSER_WINDOW_HEIGHT=$HEIGHT

echo "Display resized successfully to ${WIDTH}x${HEIGHT}"