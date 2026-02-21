#!/bin/bash
# mullvad-fetch.sh — Fetch Mullvad WireGuard configs from the public API
#
# Reads your PrivateKey and Address from an existing .conf file,
# then generates configs for any available Mullvad server location.
#
# Usage:
#   ./mullvad-fetch.sh list                     List all available locations
#   ./mullvad-fetch.sh servers <location>       List servers in a location
#   ./mullvad-fetch.sh fetch <location>         Generate configs for a location
#   ./mullvad-fetch.sh fetch-all                Generate configs for ALL locations
#   ./mullvad-fetch.sh clean [<location>]       Remove generated configs (keeps originals)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MULLVAD_DIR="$SCRIPT_DIR/mullvad"
RELAY_API="https://api.mullvad.net/app/v1/relays"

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

    local existing_conf
    existing_conf=$(find "$MULLVAD_DIR" -maxdepth 1 -name "*.conf" -type f 2>/dev/null | head -1)

    if [ -z "$existing_conf" ]; then
        echo "ERROR: No existing .conf files found in $MULLVAD_DIR"
        echo "Need at least one existing config to extract PrivateKey and Address."
        echo "Download one from https://mullvad.net/en/account/#/wireguard-config/"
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

    echo "Available Mullvad WireGuard locations"
    echo "====================================="
    echo ""
    printf "  %-14s %-35s %s\n" "LOCATION" "CITY, COUNTRY" "SERVERS"
    printf "  %-14s %-35s %s\n" "--------" "-------------" "-------"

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
        | "  \($loc)  \($info.city), \($info.country)  \(.count)"
    ' | while IFS= read -r line; do
        # Parse and re-format with proper alignment
        loc=$(echo "$line" | awk '{print $1}')
        count=$(echo "$line" | awk '{print $NF}')
        city=$(echo "$line" | sed "s/^  $loc  //" | sed "s/  $count$//")
        printf "  %-14s %-35s %s\n" "$loc" "$city" "$count"
    done

    echo ""
    echo "Usage: $0 fetch <location>  (e.g., $0 fetch us-nyc)"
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
        conf_file="$MULLVAD_DIR/${hostname}.conf"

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

    echo "    -> $generated config(s) written"
}

cmd_fetch() {
    local location="$1"
    get_interface_config
    fetch_relays

    echo ""
    echo "Generating configs for: $location"
    generate_configs "$location"
    echo ""
    echo "Done! Configs saved to $MULLVAD_DIR/"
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
    echo "Generating configs for all $loc_count locations..."
    echo ""

    local total=0
    while IFS= read -r location; do
        generate_configs "$location"
        total=$((total + 1))
    done <<< "$locations"

    local conf_count
    conf_count=$(find "$MULLVAD_DIR" -name "*.conf" -type f | wc -l)

    echo ""
    echo "Done! $conf_count total config(s) in $MULLVAD_DIR/"
}

cmd_clean() {
    local pattern="${1:-}"

    if [ -z "$pattern" ]; then
        echo "This will remove ALL .conf files except nl-ams-* (your originals)."
        read -rp "Continue? [y/N] " confirm
        if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
            echo "Aborted."
            exit 0
        fi

        local count=0
        while IFS= read -r f; do
            local basename
            basename=$(basename "$f")
            if [[ ! "$basename" =~ ^nl-ams- ]]; then
                rm "$f"
                count=$((count + 1))
            fi
        done < <(find "$MULLVAD_DIR" -maxdepth 1 -name "*.conf" -type f)

        echo "Removed $count config(s). Original nl-ams-* configs preserved."
    else
        local count=0
        while IFS= read -r f; do
            rm "$f"
            count=$((count + 1))
        done < <(find "$MULLVAD_DIR" -maxdepth 1 -name "${pattern}-*.conf" -type f)

        echo "Removed $count config(s) matching '${pattern}-*'."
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
    clean)
        cmd_clean "${2:-}"
        ;;
    *)
        echo "Mullvad WireGuard Config Fetcher"
        echo "================================"
        echo ""
        echo "Fetches server configs from the Mullvad API and generates"
        echo "WireGuard .conf files using your existing credentials."
        echo ""
        echo "Commands:"
        echo "  $0 list                  List all available locations"
        echo "  $0 servers <location>    Show servers in a location"
        echo "  $0 fetch <location>      Generate configs for a location"
        echo "  $0 fetch-all             Generate configs for ALL locations"
        echo "  $0 clean [<location>]    Remove generated configs"
        echo ""
        echo "Examples:"
        echo "  $0 list"
        echo "  $0 fetch se-got          Gothenburg, Sweden"
        echo "  $0 fetch us-nyc          New York, USA"
        echo "  $0 fetch-all             Every available location"
        echo "  $0 clean us-nyc          Remove only us-nyc configs"
        echo "  $0 clean                 Remove all except nl-ams originals"
        ;;
esac
