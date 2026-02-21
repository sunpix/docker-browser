#!/bin/bash
# mullvad-fetch.sh — Fetch and manage Mullvad WireGuard configs
#
# Configs are organized into two directories:
#   mullvad/all/     — All fetched configs (from Mullvad API)
#   mullvad/active/  — Symlinks to configs that WireGuard will use
#
# Usage:
#   ./mullvad-fetch.sh list                     List all Mullvad locations
#   ./mullvad-fetch.sh servers <location>       List servers in a location
#   ./mullvad-fetch.sh fetch <location>         Fetch configs for a location
#   ./mullvad-fetch.sh fetch-all                Fetch configs for ALL locations
#   ./mullvad-fetch.sh activate <location>      Activate a location (add to active/)
#   ./mullvad-fetch.sh deactivate <location>    Deactivate a location (remove from active/)
#   ./mullvad-fetch.sh status                   Show active vs available configs

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
AVAILABLE_DIR="$SCRIPT_DIR/mullvad/all"
ACTIVE_DIR="$SCRIPT_DIR/mullvad/active"
RELAY_API="https://api.mullvad.net/app/v1/relays"

# Ensure directories exist
mkdir -p "$AVAILABLE_DIR" "$ACTIVE_DIR"

# Check dependencies
for cmd in curl jq; do
    if ! command -v "$cmd" &>/dev/null; then
        echo "ERROR: '$cmd' is required but not installed."
        exit 1
    fi
done

# --- Caching ---

RELAY_DATA=""
PRIVATE_KEY=""
ADDRESS=""
DNS=""
INTERFACE_LOADED=false

fetch_relays() {
    if [ -n "$RELAY_DATA" ]; then return; fi
    echo "Fetching relay list from Mullvad API..." >&2
    RELAY_DATA=$(curl -s "$RELAY_API")
    if [ -z "$RELAY_DATA" ] || ! echo "$RELAY_DATA" | jq -e '.wireguard' &>/dev/null; then
        echo "ERROR: Failed to fetch relay data from $RELAY_API"
        exit 1
    fi
}

get_interface_config() {
    if [ "$INTERFACE_LOADED" = true ]; then return; fi

    # Look for an existing config in available/ or active/
    local existing_conf
    existing_conf=$(find "$AVAILABLE_DIR" "$ACTIVE_DIR" -maxdepth 1 -name "*.conf" -type f 2>/dev/null | head -1)

    if [ -z "$existing_conf" ]; then
        echo "ERROR: No existing .conf files found."
        echo "Need at least one config to extract PrivateKey and Address."
        echo "Download one from https://mullvad.net/en/account/#/wireguard-config/"
        echo "and place it in mullvad/all/"
        exit 1
    fi

    PRIVATE_KEY=$(grep "^PrivateKey" "$existing_conf" | head -1 | sed 's/^PrivateKey\s*=\s*//')
    ADDRESS=$(grep "^Address" "$existing_conf" | head -1 | sed 's/^Address\s*=\s*//')
    DNS=$(grep "^DNS" "$existing_conf" | head -1 | sed 's/^DNS\s*=\s*//' || echo "10.64.0.1")

    if [ -z "$PRIVATE_KEY" ] || [ -z "$ADDRESS" ]; then
        echo "ERROR: Could not extract PrivateKey or Address from $existing_conf"
        exit 1
    fi

    echo "Using credentials from: $(basename "$existing_conf")" >&2
    INTERFACE_LOADED=true
}

# --- Commands ---

cmd_list() {
    fetch_relays

    # Collect active locations for marking
    local active_locations=""
    for f in "$ACTIVE_DIR"/*.conf; do
        [ -e "$f" ] || continue
        local name
        name=$(basename "$f" .conf)
        # Extract location: everything before the last -wg-NNN
        local loc
        loc=$(echo "$name" | sed 's/-wg-[0-9]*$//')
        active_locations="$active_locations $loc "
    done

    echo "Available Mullvad WireGuard locations"
    echo "====================================="
    echo ""
    printf "  %-14s %-35s %-8s %s\n" "LOCATION" "CITY, COUNTRY" "SERVERS" "STATUS"
    printf "  %-14s %-35s %-8s %s\n" "--------" "-------------" "-------" "------"

    echo "$RELAY_DATA" | jq -r '
        .locations as $locs |
        .wireguard.relays
        | map(select(.active == true))
        | group_by(.location)
        | map({
            location: .[0].location,
            count: length
        })
        | sort_by(.location)
        | .[]
        | .location as $loc
        | ($locs[$loc] // {country: "Unknown", city: "Unknown"}) as $info
        | "\(. location)|\($info.city), \($info.country)|\(.count)"
    ' | while IFS='|' read -r loc city count; do
        local status=""
        if [[ "$active_locations" == *" $loc "* ]]; then
            status="ACTIVE"
        fi
        printf "  %-14s %-35s %-8s %s\n" "$loc" "$city" "$count" "$status"
    done

    echo ""
    echo "Commands:"
    echo "  $0 fetch <location>       Fetch configs to available/"
    echo "  $0 activate <location>    Add to active/"
    echo "  $0 deactivate <location>  Remove from active/"
}

cmd_servers() {
    local location="$1"
    fetch_relays

    local count
    count=$(echo "$RELAY_DATA" | jq --arg loc "$location" '
        [.wireguard.relays[] | select(.location == $loc and .active == true)] | length
    ')

    if [ "$count" -eq 0 ]; then
        echo "No active servers found for '$location'. Use '$0 list' to see locations."
        exit 1
    fi

    echo "Servers in $location ($count active):"
    echo ""
    printf "  %-22s %-18s %-6s %s\n" "HOSTNAME" "ENDPOINT" "OWNED" "PROVIDER"
    printf "  %-22s %-18s %-6s %s\n" "--------" "--------" "-----" "--------"

    echo "$RELAY_DATA" | jq -r --arg loc "$location" '
        .wireguard.relays
        | map(select(.location == $loc and .active == true))
        | sort_by(.hostname)
        | .[]
        | "  \(.hostname)  \(.ipv4_addr_in)  \(.owned)  \(.provider)"
    ' | while IFS= read -r line; do
        hostname=$(echo "$line" | awk '{print $1}')
        ip=$(echo "$line" | awk '{print $2}')
        owned=$(echo "$line" | awk '{print $3}')
        provider=$(echo "$line" | awk '{print $4}')
        printf "  %-22s %-18s %-6s %s\n" "$hostname" "$ip" "$owned" "$provider"
    done
}

generate_configs() {
    local location="$1"

    local servers
    servers=$(echo "$RELAY_DATA" | jq -c --arg loc "$location" '
        .wireguard.relays
        | map(select(.location == $loc and .active == true))
        | sort_by(.hostname)
    ')

    local count
    count=$(echo "$servers" | jq 'length')

    if [ "$count" -eq 0 ]; then
        echo "  Skipping '$location': no active servers"
        return
    fi

    local city_info
    city_info=$(echo "$RELAY_DATA" | jq -r --arg loc "$location" '
        .locations[$loc] // {city: "Unknown", country: "Unknown"}
        | "\(.city), \(.country)"
    ')

    echo "  $location — $city_info ($count servers)"

    local generated=0
    while IFS= read -r server; do
        local hostname pubkey ipv4 conf_file
        hostname=$(echo "$server" | jq -r '.hostname')
        pubkey=$(echo "$server" | jq -r '.public_key')
        ipv4=$(echo "$server" | jq -r '.ipv4_addr_in')
        conf_file="$AVAILABLE_DIR/${hostname}.conf"

        cat > "$conf_file" <<EOF
[Interface]
PrivateKey = $PRIVATE_KEY
Address = $ADDRESS
DNS = ${DNS:-10.64.0.1}

[Peer]
PublicKey = $pubkey
AllowedIPs = 0.0.0.0/0,::0/0
Endpoint = ${ipv4}:51820
EOF

        generated=$((generated + 1))
    done < <(echo "$servers" | jq -c '.[]')

    echo "    -> $generated config(s) written to all/"
}

cmd_fetch() {
    local location="$1"
    get_interface_config
    fetch_relays

    echo ""
    echo "Fetching configs for: $location"
    generate_configs "$location"
    echo ""
    echo "Done! Configs saved to mullvad/all/"
    echo ""
    echo "To activate: $0 activate $location"
}

cmd_fetch_all() {
    get_interface_config
    fetch_relays

    local locations
    locations=$(echo "$RELAY_DATA" | jq -r '
        .wireguard.relays
        | map(select(.active == true))
        | map(.location)
        | unique
        | .[]
    ')

    local loc_count
    loc_count=$(echo "$locations" | wc -l)

    echo ""
    echo "Fetching configs for all $loc_count locations..."
    echo ""

    while IFS= read -r location; do
        generate_configs "$location"
    done <<< "$locations"

    local conf_count
    conf_count=$(find "$AVAILABLE_DIR" -name "*.conf" -type f | wc -l)

    echo ""
    echo "Done! $conf_count total config(s) in mullvad/all/"
}

cmd_activate() {
    local location="$1"

    # Find matching configs in available/
    local configs
    configs=$(find "$AVAILABLE_DIR" -maxdepth 1 -name "${location}-*.conf" -type f 2>/dev/null | sort)

    if [ -z "$configs" ]; then
        echo "No configs found for '$location' in all/."
        echo ""
        echo "Fetch them first: $0 fetch $location"
        exit 1
    fi

    local count=0
    while IFS= read -r conf; do
        local name
        name=$(basename "$conf")
        if [ ! -e "$ACTIVE_DIR/$name" ]; then
            cp "$conf" "$ACTIVE_DIR/$name"
            count=$((count + 1))
        fi
    done <<< "$configs"

    local total
    total=$(find "$ACTIVE_DIR" -name "${location}-*.conf" | wc -l)

    echo "Activated $count new config(s) for $location ($total total active)"
}

cmd_deactivate() {
    local location="$1"

    local count=0
    while IFS= read -r f; do
        [ -e "$f" ] || continue
        rm "$f"
        count=$((count + 1))
    done < <(find "$ACTIVE_DIR" -maxdepth 1 -name "${location}-*.conf" 2>/dev/null)

    if [ "$count" -eq 0 ]; then
        echo "No active configs found for '$location'."
    else
        echo "Deactivated $count config(s) for $location"
    fi
}

cmd_status() {
    echo "VPN Config Status"
    echo "================="
    echo ""

    local available_count
    local all_count
    all_count=$(find "$AVAILABLE_DIR" -name "*.conf" -type f 2>/dev/null | wc -l)

    local active_count
    active_count=$(find "$ACTIVE_DIR" -name "*.conf" 2>/dev/null | wc -l)

    echo "  All:    $all_count configs in mullvad/all/"
    echo "  Active: $active_count configs in mullvad/active/"
    echo ""

    if [ "$active_count" -gt 0 ]; then
        echo "  Active locations:"

        local locations=""
        for f in "$ACTIVE_DIR"/*.conf; do
            [ -e "$f" ] || continue
            local name
            name=$(basename "$f" .conf)
            local loc
            loc=$(echo "$name" | sed 's/-wg-[0-9]*$//')
            locations="$locations$loc"$'\n'
        done

        echo "$locations" | sort -u | while IFS= read -r loc; do
            [ -z "$loc" ] && continue
            local loc_count
            loc_count=$(find "$ACTIVE_DIR" -name "${loc}-*.conf" 2>/dev/null | wc -l)
            printf "    %-14s %s config(s)\n" "$loc" "$loc_count"
        done
    else
        echo "  No active configs! Activate with: $0 activate <location>"
    fi

    echo ""

    if [ "$all_count" -gt 0 ]; then
        local avail_locations
        avail_locations=$(find "$AVAILABLE_DIR" -name "*.conf" -type f -exec basename {} .conf \; | sed 's/-wg-[0-9]*$//' | sort -u | wc -l)
        echo "  Available locations: $avail_locations"
        echo "  Run '$0 list' to see all locations with details"
    fi
}

# --- Main ---

case "${1:-}" in
    list)
        cmd_list
        ;;
    servers)
        if [ -z "${2:-}" ]; then
            echo "Usage: $0 servers <location>"
            echo "Example: $0 servers us-nyc"
            exit 1
        fi
        cmd_servers "$2"
        ;;
    fetch)
        if [ -z "${2:-}" ]; then
            echo "Usage: $0 fetch <location>"
            echo "Example: $0 fetch us-nyc"
            echo ""
            echo "Use '$0 list' to see available locations."
            exit 1
        fi
        cmd_fetch "$2"
        ;;
    fetch-all)
        cmd_fetch_all
        ;;
    activate)
        if [ -z "${2:-}" ]; then
            echo "Usage: $0 activate <location>"
            echo "Example: $0 activate us-nyc"
            exit 1
        fi
        cmd_activate "$2"
        ;;
    deactivate)
        if [ -z "${2:-}" ]; then
            echo "Usage: $0 deactivate <location>"
            echo "Example: $0 deactivate us-nyc"
            exit 1
        fi
        cmd_deactivate "$2"
        ;;
    status)
        cmd_status
        ;;
    *)
        echo "Mullvad WireGuard Config Manager"
        echo "================================"
        echo ""
        echo "Fetches server configs from the Mullvad API and manages"
        echo "which VPN endpoints are active for WireGuard to use."
        echo ""
        echo "  mullvad/all/     All fetched configs"
        echo "  mullvad/active/  Configs WireGuard will use"
        echo ""
        echo "Commands:"
        echo "  $0 list                    List all Mullvad locations"
        echo "  $0 servers <location>      Show servers in a location"
        echo "  $0 fetch <location>        Fetch configs to all/"
        echo "  $0 fetch-all               Fetch ALL locations to all/"
        echo "  $0 activate <location>     Activate a location"
        echo "  $0 deactivate <location>   Deactivate a location"
        echo "  $0 status                  Show active vs available"
        echo ""
        echo "Examples:"
        echo "  $0 fetch-all               Fetch every Mullvad location"
        echo "  $0 activate us-nyc         Activate New York servers"
        echo "  $0 activate se-sto         Activate Stockholm servers"
        echo "  $0 deactivate nl-ams       Deactivate Amsterdam servers"
        echo "  $0 status                  See what's active"
        ;;
esac
