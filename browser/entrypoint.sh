#!/bin/bash

echo "Fixing ownership of Chromium profile directory..."
mkdir -p /home/user/.config
chown -R user:user /home/user/.config
chmod -R 770 /home/user/.config

echo "Switching to user 'user'..."

# Trap SIGTERM and SIGINT to stop Puppeteer cleanly
trap 'echo "Stopping Puppeteer..."; pkill -TERM -u user node; exit 0' SIGTERM SIGINT

echo "Setting timezone to $TZ..."
echo $TZ | tee /etc/timezone
ln -sf /usr/share/zoneinfo/$TZ /etc/localtime

# Run Puppeteer as 'user' and keep process in the foreground
# Use su without - to preserve environment variables
su user -c "/home/user/browser/startup.sh" &

chown -R user:user /home/user/browser

# Wait for Puppeteer process
wait $!