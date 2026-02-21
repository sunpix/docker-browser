#!/bin/bash
#
# VPN Slot Manager — Network namespace-based WireGuard tunnels with SOCKS5 proxies.
#
# Each slot creates:
#   - Network namespace: vpn-{i}
#   - Veth pair: veth-br{i} (default ns, 10.200.{i}.1/30) <-> veth-ns{i} (vpn ns, 10.200.{i}.2/30)
#   - WireGuard interface inside namespace with selected Mullvad config
#   - microsocks SOCKS5 proxy listening on 10.200.{i}.2:1080
#   - DNS resolution via Mullvad DNS (10.64.0.1)
#
# State is stored in /var/run/vpn-slots/ (file-based, shared across processes).
#

VPN_CONFIG_DIR="/vpn/active"
MAX_VPN_SLOTS="${MAX_VPN_SLOTS:-5}"
STATE_DIR="/var/run/vpn-slots"
LOCK_FILE="/var/run/vpn-slots.lock"

# Ensure state directory exists
mkdir -p "$STATE_DIR"

##
# Acquire an exclusive lock for slot operations.
##
acquire_lock() {
  exec 9>"$LOCK_FILE"
  flock -w 10 9 || {
    echo "[VPN Slot] ERROR: Failed to acquire lock" >&2
    return 1
  }
}

##
# Release lock.
##
release_lock() {
  flock -u 9 2>/dev/null
  exec 9>&- 2>/dev/null
}

##
# Get the list of available config names (without .conf extension).
##
list_configs() {
  local configs=()
  for f in "$VPN_CONFIG_DIR"/*.conf; do
    [ -f "$f" ] || continue
    configs+=("$(basename "$f" .conf)")
  done
  printf '%s\n' "${configs[@]}"
}

##
# Count active slots.
##
count_slots() {
  local count=0
  for f in "$STATE_DIR"/slot-*.json; do
    [ -f "$f" ] && ((count++))
  done
  echo "$count"
}

##
# Parse a WireGuard config file and extract fields.
# Sets: WG_PRIVATE_KEY, WG_ADDRESS_V4, WG_ADDRESS_V6, WG_PEER_PUBLIC_KEY, WG_PEER_ENDPOINT, WG_PEER_ALLOWED_IPS
##
parse_wg_config() {
  local config_path="$1"
  WG_PRIVATE_KEY=""
  WG_ADDRESS_V4=""
  WG_ADDRESS_V6=""
  WG_PEER_PUBLIC_KEY=""
  WG_PEER_ENDPOINT=""
  WG_PEER_ALLOWED_IPS=""

  local section=""
  while IFS= read -r line; do
    line="${line%%#*}"       # strip comments
    line="${line// /}"       # strip spaces
    [ -z "$line" ] && continue

    case "$line" in
      \[Interface\]) section="interface" ;;
      \[Peer\])      section="peer" ;;
      *)
        local key="${line%%=*}"
        local val="${line#*=}"
        case "$section" in
          interface)
            case "$key" in
              PrivateKey) WG_PRIVATE_KEY="$val" ;;
              Address)
                IFS=',' read -ra addrs <<< "$val"
                for addr in "${addrs[@]}"; do
                  addr="${addr// /}"
                  if [[ "$addr" == *:* ]]; then
                    WG_ADDRESS_V6="$addr"
                  else
                    WG_ADDRESS_V4="$addr"
                  fi
                done
                ;;
            esac
            ;;
          peer)
            case "$key" in
              PublicKey)   WG_PEER_PUBLIC_KEY="$val" ;;
              Endpoint)    WG_PEER_ENDPOINT="$val" ;;
              AllowedIPs)  WG_PEER_ALLOWED_IPS="$val" ;;
            esac
            ;;
        esac
        ;;
    esac
  done < "$config_path"
}

##
# Verify WireGuard handshake is established inside a namespace.
# Triggers traffic to force a handshake, then polls for a recent handshake timestamp.
# Usage: verify_handshake <namespace> <timeout_seconds>
# Returns 0 on success, 1 on timeout (warn but don't fail).
##
verify_handshake() {
  local ns="$1"
  local timeout="${2:-8}"
  local wg_iface="wg0"

  # Trigger traffic to force a WireGuard handshake (fire-and-forget)
  ip netns exec "$ns" curl -so /dev/null --max-time 3 http://10.64.0.1/ 2>/dev/null &

  local start
  start=$(date +%s)
  while true; do
    local elapsed=$(( $(date +%s) - start ))
    if [ "$elapsed" -ge "$timeout" ]; then
      echo "[VPN Slot] WARNING: WireGuard handshake not confirmed in ${ns} after ${timeout}s" >&2
      return 1
    fi

    # Read latest handshake timestamp from wg dump (column 5 of peer line)
    local latest_handshake
    latest_handshake=$(ip netns exec "$ns" wg show "$wg_iface" dump 2>/dev/null | tail -1 | awk '{print $5}')
    if [ -n "$latest_handshake" ] && [ "$latest_handshake" -gt 0 ] 2>/dev/null; then
      local handshake_age=$(( $(date +%s) - latest_handshake ))
      if [ "$handshake_age" -lt 10 ]; then
        echo "[VPN Slot] WireGuard handshake confirmed in ${ns} (${handshake_age}s ago)" >&2
        return 0
      fi
    fi

    sleep 0.5
  done
}

##
# Create a VPN slot.
# Usage: create_slot <slot_index> <config_path>
##
create_slot() {
  local idx="$1"
  local config_path="$2"
  local config_name
  config_name="$(basename "$config_path" .conf)"
  local ns="vpn-${idx}"
  local veth_br="veth-br${idx}"
  local veth_ns="veth-ns${idx}"
  local ip_br="10.200.${idx}.1"
  local ip_ns="10.200.${idx}.2"
  local wg_iface="wg0"

  echo "[VPN Slot] Creating slot ${idx} with config ${config_name}..." >&2

  # Parse config
  parse_wg_config "$config_path"
  if [ -z "$WG_PRIVATE_KEY" ] || [ -z "$WG_PEER_PUBLIC_KEY" ] || [ -z "$WG_PEER_ENDPOINT" ]; then
    echo "[VPN Slot] ERROR: Failed to parse config ${config_path}" >&2
    return 1
  fi

  # Create network namespace
  ip netns add "$ns" 2>/dev/null || {
    echo "[VPN Slot] ERROR: Failed to create namespace ${ns}" >&2
    return 1
  }

  # Set up DNS inside namespace — use public resolvers (independent of tunnel health)
  mkdir -p "/etc/netns/${ns}"
  printf 'nameserver 10.64.0.1\nnameserver 1.1.1.1\nnameserver 8.8.8.8\n' > "/etc/netns/${ns}/resolv.conf"

  # Bring up loopback in namespace
  ip netns exec "$ns" ip link set lo up

  # Create veth pair
  ip link add "$veth_br" type veth peer name "$veth_ns" || {
    echo "[VPN Slot] ERROR: Failed to create veth pair" >&2
    ip netns delete "$ns"
    return 1
  }

  # Move one end into namespace
  ip link set "$veth_ns" netns "$ns"

  # Configure addresses
  ip addr add "${ip_br}/30" dev "$veth_br"
  ip link set "$veth_br" up
  ip netns exec "$ns" ip addr add "${ip_ns}/30" dev "$veth_ns"
  ip netns exec "$ns" ip link set "$veth_ns" up

  # Create WireGuard interface inside namespace
  ip netns exec "$ns" ip link add "$wg_iface" type wireguard || {
    echo "[VPN Slot] ERROR: Failed to create WireGuard interface in ${ns}" >&2
    destroy_slot "$idx"
    return 1
  }

  # Write WireGuard private key to temp file
  local keyfile="/tmp/wg-key-${idx}"
  echo "$WG_PRIVATE_KEY" > "$keyfile"
  chmod 600 "$keyfile"

  # Configure WireGuard
  ip netns exec "$ns" wg set "$wg_iface" \
    private-key "$keyfile" \
    peer "$WG_PEER_PUBLIC_KEY" \
    endpoint "$WG_PEER_ENDPOINT" \
    allowed-ips "0.0.0.0/0" \
    persistent-keepalive 25

  rm -f "$keyfile"

  # Assign the Mullvad tunnel IP
  ip netns exec "$ns" ip addr add "$WG_ADDRESS_V4" dev "$wg_iface"
  ip netns exec "$ns" ip link set "$wg_iface" up

  # Extract endpoint IP (strip port)
  local endpoint_ip="${WG_PEER_ENDPOINT%%:*}"

  # Route WireGuard endpoint through veth to default namespace (avoids circular routing)
  ip netns exec "$ns" ip route add "${endpoint_ip}/32" via "$ip_br" dev "$veth_ns"

  # Route all other traffic through WireGuard tunnel
  ip netns exec "$ns" ip route add default dev "$wg_iface"

  # In default NS: add explicit /32 route for this endpoint through Docker gateway (eth0)
  # This bypasses wg-quick's policy routing (suppress_prefixlength 0 allows /32 from main table)
  local docker_gw
  docker_gw=$(ip route show default dev eth0 2>/dev/null | awk '{print $3}' | head -1)
  if [ -n "$docker_gw" ]; then
    ip route add "${endpoint_ip}/32" via "$docker_gw" dev eth0 2>/dev/null || true
  fi

  # Allow forwarding and NAT for slot traffic
  iptables -I FORWARD -i "$veth_br" -j ACCEPT 2>/dev/null || true
  iptables -I FORWARD -o "$veth_br" -m state --state RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
  iptables -t nat -A POSTROUTING -s "${ip_ns}/32" -j MASQUERADE 2>/dev/null || true

  # MSS clamping inside namespace — match TCP MSS to WireGuard MTU
  ip netns exec "$ns" iptables -t mangle -A POSTROUTING -o "$wg_iface" -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true

  # Start microsocks SOCKS5 proxy inside namespace
  # Redirect stdout/stderr to prevent blocking command substitution in callers
  ip netns exec "$ns" microsocks -i "$ip_ns" -p 1080 </dev/null >/dev/null 2>&1 &
  local socks_pid=$!
  sleep 0.5

  # Verify microsocks is running
  if ! kill -0 "$socks_pid" 2>/dev/null; then
    echo "[VPN Slot] ERROR: microsocks failed to start in ${ns}" >&2
    destroy_slot "$idx"
    return 1
  fi

  # Verify WireGuard handshake (warn on timeout, don't fail — tunnel may still come up)
  verify_handshake "$ns" 8

  # Write state file
  cat > "${STATE_DIR}/slot-${idx}.json" <<EOF
{"slotId":${idx},"config":"${config_name}","socksProxy":"${ip_ns}:1080","socksPid":${socks_pid},"endpoint":"${WG_PEER_ENDPOINT}"}
EOF

  echo "[VPN Slot] Slot ${idx} ready: ${config_name} -> socks5://${ip_ns}:1080" >&2
  return 0
}

##
# Hot-swap WireGuard config inside an existing slot (no microsocks restart).
# Usage: reconfig_slot <slot_index> <new_config_path>
##
reconfig_slot() {
  local idx="$1"
  local config_path="$2"
  local config_name
  config_name="$(basename "$config_path" .conf)"
  local ns="vpn-${idx}"
  local wg_iface="wg0"
  local ip_br="10.200.${idx}.1"
  local ip_ns="10.200.${idx}.2"
  local state_file="${STATE_DIR}/slot-${idx}.json"

  if [ ! -f "$state_file" ]; then
    echo "[VPN Slot] ERROR: Slot ${idx} does not exist" >&2
    return 1
  fi

  echo "[VPN Slot] Reconfiguring slot ${idx} → ${config_name}..." >&2

  # Parse new config
  parse_wg_config "$config_path"
  if [ -z "$WG_PRIVATE_KEY" ] || [ -z "$WG_PEER_PUBLIC_KEY" ] || [ -z "$WG_PEER_ENDPOINT" ]; then
    echo "[VPN Slot] ERROR: Failed to parse config ${config_path}" >&2
    return 1
  fi

  local new_endpoint_ip="${WG_PEER_ENDPOINT%%:*}"

  # Read old endpoint from state
  local old_endpoint
  old_endpoint=$(jq -r '.endpoint // empty' "$state_file" 2>/dev/null)
  local old_endpoint_ip="${old_endpoint%%:*}"

  # Remove old endpoint routes
  if [ -n "$old_endpoint_ip" ]; then
    ip netns exec "$ns" ip route del "${old_endpoint_ip}/32" 2>/dev/null || true
    ip route del "${old_endpoint_ip}/32" 2>/dev/null || true
  fi

  # Remove old default route through wg0
  ip netns exec "$ns" ip route del default 2>/dev/null || true

  # Bring down wg0, flush addresses
  ip netns exec "$ns" ip link set "$wg_iface" down
  ip netns exec "$ns" ip addr flush dev "$wg_iface"

  # Remove all existing peers (different servers have different public keys;
  # without this, the old peer stays and both claim allowed-ips 0.0.0.0/0,
  # causing traffic to route to the stale peer → "handshake: never")
  local old_peer
  for old_peer in $(ip netns exec "$ns" wg show "$wg_iface" peers 2>/dev/null); do
    ip netns exec "$ns" wg set "$wg_iface" peer "$old_peer" remove 2>/dev/null || true
  done

  # Write new private key
  local keyfile="/tmp/wg-key-${idx}"
  echo "$WG_PRIVATE_KEY" > "$keyfile"
  chmod 600 "$keyfile"

  # Reconfigure wg0 with new key, peer, endpoint
  ip netns exec "$ns" wg set "$wg_iface" \
    private-key "$keyfile" \
    peer "$WG_PEER_PUBLIC_KEY" \
    endpoint "$WG_PEER_ENDPOINT" \
    allowed-ips "0.0.0.0/0" \
    persistent-keepalive 25

  rm -f "$keyfile"

  # Assign new tunnel IP, bring wg0 up
  ip netns exec "$ns" ip addr add "$WG_ADDRESS_V4" dev "$wg_iface"
  ip netns exec "$ns" ip link set "$wg_iface" up

  # Add new endpoint route (through veth to default ns)
  ip netns exec "$ns" ip route add "${new_endpoint_ip}/32" via "$ip_br" dev "veth-ns${idx}"

  # Add new default route through wg0
  ip netns exec "$ns" ip route add default dev "$wg_iface"

  # Add endpoint route in default ns (Docker gateway)
  local docker_gw
  docker_gw=$(ip route show default dev eth0 2>/dev/null | awk '{print $3}' | head -1)
  if [ -n "$docker_gw" ]; then
    ip route add "${new_endpoint_ip}/32" via "$docker_gw" dev eth0 2>/dev/null || true
  fi

  # Verify WireGuard handshake with new config (warn on timeout, don't fail)
  verify_handshake "$ns" 8

  # Read existing socks info from state
  local socks_pid socks_proxy
  socks_pid=$(jq -r '.socksPid // empty' "$state_file" 2>/dev/null)
  socks_proxy=$(jq -r '.socksProxy // empty' "$state_file" 2>/dev/null)

  # Update state file (same slotId/socksProxy/socksPid, new config/endpoint)
  cat > "$state_file" <<EOF
{"slotId":${idx},"config":"${config_name}","socksProxy":"${socks_proxy}","socksPid":${socks_pid},"endpoint":"${WG_PEER_ENDPOINT}"}
EOF

  echo "[VPN Slot] Slot ${idx} reconfigured: ${config_name} -> socks5://${socks_proxy}" >&2
  return 0
}

##
# Destroy a VPN slot.
# Usage: destroy_slot <slot_index>
##
destroy_slot() {
  local idx="$1"
  local ns="vpn-${idx}"
  local veth_br="veth-br${idx}"

  echo "[VPN Slot] Destroying slot ${idx}..." >&2

  # Kill microsocks via state file
  if [ -f "${STATE_DIR}/slot-${idx}.json" ]; then
    local pid
    pid=$(jq -r '.socksPid // empty' "${STATE_DIR}/slot-${idx}.json" 2>/dev/null)
    if [ -n "$pid" ]; then
      kill "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
    fi
  fi

  # Remove iptables rules
  local ip_ns="10.200.${idx}.2"
  iptables -D FORWARD -i "$veth_br" -j ACCEPT 2>/dev/null || true
  iptables -D FORWARD -o "$veth_br" -m state --state RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
  iptables -t nat -D POSTROUTING -s "${ip_ns}/32" -j MASQUERADE 2>/dev/null || true

  # Remove endpoint route from default NS
  if [ -f "${STATE_DIR}/slot-${idx}.json" ]; then
    local endpoint
    endpoint=$(jq -r '.endpoint // empty' "${STATE_DIR}/slot-${idx}.json" 2>/dev/null)
    if [ -n "$endpoint" ]; then
      local endpoint_ip="${endpoint%%:*}"
      ip route del "${endpoint_ip}/32" 2>/dev/null || true
    fi
  fi

  # Remove veth from default namespace (removes both ends)
  ip link delete "$veth_br" 2>/dev/null || true

  # Delete namespace (kills remaining processes, removes interfaces)
  ip netns delete "$ns" 2>/dev/null || true

  # Clean DNS config
  rm -rf "/etc/netns/${ns}" 2>/dev/null || true

  # Clean temp key
  rm -f "/tmp/wg-key-${idx}" 2>/dev/null || true

  # Remove state file
  rm -f "${STATE_DIR}/slot-${idx}.json" 2>/dev/null || true

  echo "[VPN Slot] Slot ${idx} destroyed" >&2
}

##
# Get WireGuard health for a slot.
# Outputs JSON with handshake, transfer, and connectivity info.
##
slot_wg_health() {
  local idx="$1"
  local ns="vpn-${idx}"

  # Check namespace exists
  if ! ip netns list 2>/dev/null | grep -q "^${ns} "; then
    echo '{"wgUp":false,"connected":false,"lastHandshake":0,"handshakeAgo":-1,"transferRx":0,"transferTx":0}'
    return
  fi

  # Get WireGuard peer dump (machine-readable)
  local dump
  dump=$(ip netns exec "$ns" wg show wg0 dump 2>/dev/null | tail -1)
  if [ -z "$dump" ]; then
    echo '{"wgUp":false,"connected":false,"lastHandshake":0,"handshakeAgo":-1,"transferRx":0,"transferTx":0}'
    return
  fi

  # dump columns: public_key preshared_key endpoint allowed_ips latest_handshake transfer_rx transfer_tx persistent_keepalive
  local latest_handshake transfer_rx transfer_tx
  latest_handshake=$(echo "$dump" | awk '{print $5}')
  transfer_rx=$(echo "$dump" | awk '{print $6}')
  transfer_tx=$(echo "$dump" | awk '{print $7}')

  local handshake_ago=-1
  local connected=false
  if [ "$latest_handshake" -gt 0 ] 2>/dev/null; then
    handshake_ago=$(( $(date +%s) - latest_handshake ))
    # WireGuard handshakes happen every ~2 minutes; >180s without one means trouble
    if [ "$handshake_ago" -lt 180 ]; then
      connected=true
    fi
  fi

  echo "{\"wgUp\":true,\"connected\":${connected},\"lastHandshake\":${latest_handshake:-0},\"handshakeAgo\":${handshake_ago},\"transferRx\":${transfer_rx:-0},\"transferTx\":${transfer_tx:-0}}"
}

##
# List active slots as JSON (with WireGuard health).
##
list_slots() {
  echo "["
  local first=true
  for f in "$STATE_DIR"/slot-*.json; do
    [ -f "$f" ] || continue
    local data
    data=$(cat "$f")
    local pid slot_id
    pid=$(echo "$data" | jq -r '.socksPid // empty')
    slot_id=$(echo "$data" | jq -r '.slotId // empty')
    local running=false
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      running=true
    fi
    local health='{}'
    if [ -n "$slot_id" ]; then
      health=$(slot_wg_health "$slot_id")
    fi
    if [ "$first" = true ]; then
      first=false
    else
      echo ","
    fi
    echo "$data" | jq -c ". + {\"running\": $running, \"health\": ${health}} | del(.socksPid)"
  done
  echo "]"
}

##
# Reconnect a slot: destroy and recreate with the same config.
# Usage: reconnect_slot <slot_index>
##
reconnect_slot() {
  local idx="$1"
  local state_file="${STATE_DIR}/slot-${idx}.json"

  if [ ! -f "$state_file" ]; then
    echo "[VPN Slot] ERROR: Slot ${idx} does not exist" >&2
    return 1
  fi

  local config_name
  config_name=$(jq -r '.config // empty' "$state_file" 2>/dev/null)
  if [ -z "$config_name" ]; then
    echo "[VPN Slot] ERROR: Cannot read config for slot ${idx}" >&2
    return 1
  fi

  local config_path="${VPN_CONFIG_DIR}/${config_name}.conf"
  if [ ! -f "$config_path" ]; then
    echo "[VPN Slot] ERROR: Config file not found: ${config_path}" >&2
    return 1
  fi

  echo "[VPN Slot] Reconnecting slot ${idx} (${config_name})..." >&2
  destroy_slot "$idx"
  create_slot "$idx" "$config_path"
}

##
# Find the next available slot index.
##
next_available_slot() {
  for ((i=0; i<100; i++)); do
    if [ ! -f "${STATE_DIR}/slot-${i}.json" ]; then
      echo "$i"
      return 0
    fi
  done
  return 1
}

##
# Pick the next config using round-robin (stored in state file).
##
next_config_rr() {
  local configs
  mapfile -t configs < <(list_configs)
  local count=${#configs[@]}
  if [ "$count" -eq 0 ]; then
    return 1
  fi

  local rr_file="${STATE_DIR}/.rr_index"
  local rr_index=0
  if [ -f "$rr_file" ]; then
    rr_index=$(cat "$rr_file" 2>/dev/null || echo 0)
  fi

  local config="${configs[$((rr_index % count))]}"
  echo $(( (rr_index + 1) % count )) > "$rr_file"
  echo "$config"
}

##
# Assign a slot: auto-select or use specified config.
# Usage: assign_slot [config_name]
# Outputs JSON result.
##
assign_slot() {
  local requested_config="$1"

  acquire_lock || return 1

  local current_count
  current_count=$(count_slots)

  if [ "$current_count" -ge "$MAX_VPN_SLOTS" ]; then
    release_lock
    echo "{\"error\":\"Max VPN slots reached (${MAX_VPN_SLOTS})\"}"
    return 1
  fi

  local config_name
  if [ -n "$requested_config" ]; then
    config_name="$requested_config"
  else
    config_name=$(next_config_rr) || {
      release_lock
      echo '{"error":"No VPN configs available"}'
      return 1
    }
  fi

  local config_path="${VPN_CONFIG_DIR}/${config_name}.conf"
  if [ ! -f "$config_path" ]; then
    release_lock
    echo "{\"error\":\"Config not found: ${config_name}\"}"
    return 1
  fi

  local slot_idx
  slot_idx=$(next_available_slot) || {
    release_lock
    echo '{"error":"No slot index available"}'
    return 1
  }

  if create_slot "$slot_idx" "$config_path"; then
    release_lock
    local ip_ns="10.200.${slot_idx}.2"
    echo "{\"slotId\":${slot_idx},\"config\":\"${config_name}\",\"socksProxy\":\"${ip_ns}:1080\"}"
    return 0
  else
    release_lock
    echo '{"error":"Failed to create VPN slot"}'
    return 1
  fi
}

##
# Destroy all active slots (cleanup).
##
destroy_all_slots() {
  for f in "$STATE_DIR"/slot-*.json; do
    [ -f "$f" ] || continue
    local idx
    idx=$(jq -r '.slotId' "$f" 2>/dev/null)
    [ -n "$idx" ] && destroy_slot "$idx"
  done
}
