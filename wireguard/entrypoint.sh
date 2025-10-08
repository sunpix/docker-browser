#!/bin/bash

# Trap SIGTERM to force fast shutdown
trap 'wg-quick down wg0; exit 0' SIGTERM SIGINT

# Find all .conf files in /vpn directory
configs=(/vpn/*.conf)

# Check if any config files exist
if [ ! -e "${configs[0]}" ]; then
    echo "ERROR: No WireGuard configuration files found in /vpn/"
    echo "Please download your Mullvad WireGuard configs and place them in the wireguard/mullvad/ directory"
    exit 1
fi

# Pick a random config file
selected_config="${configs[$RANDOM % ${#configs[@]}]}"
echo "Found ${#configs[@]} WireGuard configuration(s)"
echo "Selected: $(basename "$selected_config")"

# Copy and modify config to remove DNS (handled by Docker)
# This prevents conflicts with container DNS settings
grep -v "^DNS" "$selected_config" > /etc/wireguard/wg0.conf
chmod 600 /etc/wireguard/wg0.conf

# Create a wrapper for sysctl that always succeeds
# This is needed because docker-compose already sets the sysctls
cat > /usr/local/bin/sysctl_wrapper << 'EOF'
#!/bin/bash
/sbin/sysctl "$@" 2>/dev/null || true
EOF
chmod +x /usr/local/bin/sysctl_wrapper

# Temporarily replace sysctl with our wrapper
mv /sbin/sysctl /sbin/sysctl.orig
ln -s /usr/local/bin/sysctl_wrapper /sbin/sysctl

# Start WireGuard
echo "Starting WireGuard..."
wg-quick up wg0

# Restore original sysctl
rm /sbin/sysctl
mv /sbin/sysctl.orig /sbin/sysctl

# Check if connection is established
if ip link show wg0 &>/dev/null; then
    echo "WireGuard connection established"
    wg show
else
    echo "Failed to establish WireGuard connection"
    exit 1
fi

# Keep container running and wait for signals
sleep infinity &
wait $!
