#!/bin/bash

echo "Fixing ownership of browser profile directory..."
mkdir -p /home/user/.config
chown -R user:user /home/user/.config
chmod -R 770 /home/user/.config

# Deploy hardened openbox config (no desktop menu, no keybindings)
# Always overwrite from build image — volume may have stale copies
mkdir -p /home/user/.config/openbox
cp -f /opt/openbox-config/* /home/user/.config/openbox/
chown -R user:user /home/user/.config/openbox

# Brave managed policy: override new tab page to about:blank
# Prevents chrome://newtab from flashing cached top-sites thumbnails
mkdir -p /etc/brave/policies/managed
echo '{"NewTabPageLocation":"about:blank"}' > /etc/brave/policies/managed/no-ntp.json

echo "Switching to user 'user'..."

# Trap SIGTERM and SIGINT to stop server cleanly
trap 'echo "Stopping server..."; pkill -TERM -u user node; exit 0' SIGTERM SIGINT

echo "Setting timezone to $TZ..."
echo $TZ | tee /etc/timezone
ln -sf /usr/share/zoneinfo/$TZ /etc/localtime

# Run startup as 'user' and keep process in the foreground
su user -c "/home/user/browser/startup.sh" &

chown -R user:user /home/user/browser

# Wait for process
wait $!