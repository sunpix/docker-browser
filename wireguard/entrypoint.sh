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

# Find all .conf files in /vpn/active directory
configs=(/vpn/active/*.conf)

# Check if any config files exist
if [ ! -e "${configs[0]}" ]; then
    echo "ERROR: No WireGuard configuration files found in /vpn/active/"
    echo "Activate configs with: ./mullvad-fetch.sh activate <location>"
    exit 1
fi

# Pick a random config file for the default tunnel
selected_config="${configs[$RANDOM % ${#configs[@]}]}"
echo "Found ${#configs[@]} WireGuard configuration(s)"
echo "Selected default tunnel: $(basename "$selected_config")"

# Copy config and patch for stability:
# 1. Strip DNS line — prevents wg-quick from overriding Docker's DNS (1.1.1.1/8.8.8.8)
#    with Mullvad's tunnel-only DNS (10.64.0.1) which fails when tunnel hiccups
# 2. Add PersistentKeepalive — keeps UDP NAT mapping alive behind Docker's NAT
#    (without this, NAT mapping expires after ~30-120s of inactivity, causing stale tunnel)
sed '/^DNS\s*=/d' "$selected_config" > /etc/wireguard/wg0.conf
# Strip IPv6 address from Address line (e.g. ",fc00:bbbb::.../128") and IPv6 from AllowedIPs
sed -i 's/,[[:space:]]*[a-fA-F0-9:]*::[^,/]*\/[0-9]*//g' /etc/wireguard/wg0.conf
sed -i 's/,\s*::0\/0//g' /etc/wireguard/wg0.conf
sed -i '/^\[Peer\]/a PersistentKeepalive = 25' /etc/wireguard/wg0.conf
chmod 600 /etc/wireguard/wg0.conf

# Create a wrapper for sysctl that always succeeds
# This is needed because docker-compose already sets the sysctls
# The wrapper calls the real binary (saved as .orig) so it doesn't recurse
cat > /usr/local/bin/sysctl_wrapper << 'EOF'
#!/bin/bash
/sbin/sysctl.orig "$@" 2>/dev/null || true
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

# Restore DNS — ensure public resolvers are primary (wg-quick may have overwritten resolv.conf)
cat > /etc/resolv.conf <<'DNSEOF'
nameserver 10.64.0.1
nameserver 1.1.1.1
nameserver 8.8.8.8
DNSEOF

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

# MSS clamping — prevent TCP packets exceeding the WireGuard MTU (1420)
# Without this, TCP can try to send packets that get silently dropped or fragmented
iptables -t mangle -A POSTROUTING -o wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu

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
