#!/bin/bash

source /vpn-slots.sh

# Trap SIGTERM to clean up all slots and default tunnel
cleanup() {
  echo "[WireGuard] Shutting down..."
  destroy_all_slots
  wg-quick down wg0 2>/dev/null
  # Kill VPN API
  [ -n "$VPN_API_PID" ] && kill "$VPN_API_PID" 2>/dev/null
  exit 0
}
trap cleanup SIGTERM SIGINT

# Find all .conf files in /vpn directory
configs=(/vpn/*.conf)

# Check if any config files exist
if [ ! -e "${configs[0]}" ]; then
    echo "ERROR: No WireGuard configuration files found in /vpn/"
    echo "Please download your Mullvad WireGuard configs and place them in the wireguard/mullvad/ directory"
    exit 1
fi

# Pick a random config file for the default tunnel
selected_config="${configs[$RANDOM % ${#configs[@]}]}"
echo "Found ${#configs[@]} WireGuard configuration(s)"
echo "Selected default tunnel: $(basename "$selected_config")"

# Copy config — keep DNS line so wg-quick routes DNS through the tunnel
cp "$selected_config" /etc/wireguard/wg0.conf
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

# Start WireGuard (default tunnel for health checks / fallback)
echo "Starting WireGuard default tunnel..."
wg-quick up wg0

# Restore original sysctl
rm /sbin/sysctl
mv /sbin/sysctl.orig /sbin/sysctl

# Check if connection is established
if ip link show wg0 &>/dev/null; then
    echo "WireGuard default tunnel established"
    wg show
else
    echo "Failed to establish WireGuard connection"
    exit 1
fi

# Enable IP forwarding (needed for veth<->namespace routing)
sysctl -w net.ipv4.ip_forward=1 2>/dev/null || true

# Initialize VPN slot state directory
mkdir -p "$STATE_DIR"
echo "VPN slot manager initialized (MAX_VPN_SLOTS=${MAX_VPN_SLOTS})"

# Start VPN slot API in background
/vpn-api.sh &
VPN_API_PID=$!
echo "VPN API started (PID: ${VPN_API_PID}, port: ${VPN_API_PORT:-9980})"

# Keep container running and wait for signals
sleep infinity &
wait $!
