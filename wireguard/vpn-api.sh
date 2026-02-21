#!/bin/bash
#
# VPN Slot HTTP API — minimal REST API using socat.
# Listens on 127.0.0.1:9980 (internal only).
#
# Endpoints:
#   GET  /slots        — List active VPN slots
#   POST /slots/assign — Create a slot (optional: ?config=nl-ams-wg-003)
#   DELETE /slots/:id  — Destroy a slot
#   GET  /configs      — List available Mullvad config names
#

source /vpn-slots.sh

VPN_API_PORT="${VPN_API_PORT:-9980}"

##
# Handle a single HTTP request (reads from stdin, writes to stdout).
##
handle_request() {
  # Read request line
  local request_line
  read -r request_line
  request_line="${request_line%%$'\r'}"

  local method path _version
  read -r method path _version <<< "$request_line"

  # Read headers
  local content_length=0
  while IFS= read -r header; do
    header="${header%%$'\r'}"
    [ -z "$header" ] && break
    if [[ "${header,,}" == content-length:* ]]; then
      content_length="${header#*:}"
      content_length="${content_length## }"
      content_length="${content_length%% }"
    fi
  done

  # Read body if present
  local body=""
  if [ "$content_length" -gt 0 ] 2>/dev/null; then
    read -r -n "$content_length" body
  fi

  # Parse path and query
  local path_only="${path%%\?*}"
  local query_string=""
  if [[ "$path" == *\?* ]]; then
    query_string="${path#*\?}"
  fi

  # Get query parameter value
  get_param() {
    local key="$1" val=""
    IFS='&' read -ra params <<< "$query_string"
    for param in "${params[@]}"; do
      local k="${param%%=*}"
      local v="${param#*=}"
      if [ "$k" = "$key" ]; then
        val="${v//%/\\x}"
        val=$(printf '%b' "$val")
        break
      fi
    done
    echo "$val"
  }

  # HTTP response helper
  send() {
    local code="$1" status="$2" body="$3"
    printf "HTTP/1.1 %s %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s" \
      "$code" "$status" "${#body}" "$body"
  }

  # Route
  case "$method $path_only" in
    "GET /slots")
      send 200 "OK" "$(list_slots)"
      ;;

    "POST /slots/assign")
      local config
      config=$(get_param "config")
      if [ -z "$config" ] && [ -n "$body" ]; then
        config=$(echo "$body" | jq -r '.config // empty' 2>/dev/null)
      fi
      local result
      result=$(assign_slot "$config" 2>/dev/null)
      if echo "$result" | jq -e '.error' >/dev/null 2>&1; then
        send 400 "Bad Request" "$result"
      else
        send 200 "OK" "$result"
      fi
      ;;

    "GET /configs")
      local json="["
      local first=true
      while IFS= read -r c; do
        [ -z "$c" ] && continue
        if [ "$first" = true ]; then first=false; else json+=","; fi
        json+="\"${c}\""
      done < <(list_configs)
      json+="]"
      send 200 "OK" "$json"
      ;;

    *)
      if [ "$method" = "POST" ] && [[ "$path_only" =~ ^/slots/([0-9]+)/switch$ ]]; then
        local slot_id="${BASH_REMATCH[1]}"
        if [ ! -f "${STATE_DIR}/slot-${slot_id}.json" ]; then
          send 404 "Not Found" '{"error":"Slot not found"}'
        else
          local config
          config=$(get_param "config")
          if [ -z "$config" ] && [ -n "$body" ]; then
            config=$(echo "$body" | jq -r '.config // empty' 2>/dev/null)
          fi
          if [ -z "$config" ]; then
            send 400 "Bad Request" '{"error":"Missing config parameter"}'
          else
            local config_path="${VPN_CONFIG_DIR}/${config}.conf"
            if [ ! -f "$config_path" ]; then
              send 400 "Bad Request" "{\"error\":\"Config not found: ${config}\"}"
            else
              acquire_lock || { send 500 "Internal Server Error" '{"error":"Lock failed"}'; return; }
              if reconfig_slot "$slot_id" "$config_path" 2>/dev/null; then
                release_lock
                local ip_ns="10.200.${slot_id}.2"
                send 200 "OK" "{\"slotId\":${slot_id},\"config\":\"${config}\",\"socksProxy\":\"${ip_ns}:1080\"}"
              else
                release_lock
                send 500 "Internal Server Error" '{"error":"Failed to reconfigure VPN slot"}'
              fi
            fi
          fi
        fi
      elif [ "$method" = "POST" ] && [[ "$path_only" =~ ^/slots/([0-9]+)/reconnect$ ]]; then
        local slot_id="${BASH_REMATCH[1]}"
        if [ ! -f "${STATE_DIR}/slot-${slot_id}.json" ]; then
          send 404 "Not Found" '{"error":"Slot not found"}'
        else
          acquire_lock || { send 500 "Internal Server Error" '{"error":"Lock failed"}'; return; }
          if reconnect_slot "$slot_id" 2>/dev/null; then
            release_lock
            local new_data
            new_data=$(cat "${STATE_DIR}/slot-${slot_id}.json" 2>/dev/null)
            send 200 "OK" "$new_data"
          else
            release_lock
            send 500 "Internal Server Error" '{"error":"Failed to reconnect VPN slot"}'
          fi
        fi
      elif [ "$method" = "DELETE" ] && [[ "$path_only" =~ ^/slots/([0-9]+)$ ]]; then
        local slot_id="${BASH_REMATCH[1]}"
        if [ -f "${STATE_DIR}/slot-${slot_id}.json" ]; then
          destroy_slot "$slot_id" 2>/dev/null
          send 200 "OK" '{"ok":true}'
        else
          send 404 "Not Found" '{"error":"Slot not found"}'
        fi
      else
        send 404 "Not Found" '{"error":"Not found"}'
      fi
      ;;
  esac
}

echo "[VPN API] Starting on 127.0.0.1:${VPN_API_PORT}..."

# Main loop: socat accepts connections and forks a handler script.
# We write handle_request into a temp script that sources vpn-slots.sh.
HANDLER_SCRIPT="/tmp/vpn-api-handler.sh"
cat > "$HANDLER_SCRIPT" <<'HANDLER'
#!/bin/bash
source /vpn-slots.sh

read -r request_line
request_line="${request_line%%$'\r'}"
method="" path="" _version=""
read -r method path _version <<< "$request_line"

content_length=0
while IFS= read -r header; do
  header="${header%%$'\r'}"
  [ -z "$header" ] && break
  if [[ "${header,,}" == content-length:* ]]; then
    content_length="${header#*:}"
    content_length="${content_length## }"
    content_length="${content_length%% }"
  fi
done

body=""
if [ "$content_length" -gt 0 ] 2>/dev/null; then
  read -r -n "$content_length" body
fi

path_only="${path%%\?*}"
query_string=""
[[ "$path" == *\?* ]] && query_string="${path#*\?}"

get_param() {
  local key="$1" val=""
  IFS='&' read -ra params <<< "$query_string"
  for param in "${params[@]}"; do
    local k="${param%%=*}" v="${param#*=}"
    [ "$k" = "$key" ] && { val=$(printf '%b' "${v//%/\\x}"); break; }
  done
  echo "$val"
}

send() {
  local code="$1" status="$2" rbody="$3"
  printf "HTTP/1.1 %s %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s" \
    "$code" "$status" "${#rbody}" "$rbody"
}

case "$method $path_only" in
  "GET /slots")
    send 200 "OK" "$(list_slots)"
    ;;
  "POST /slots/assign")
    config=$(get_param "config")
    [ -z "$config" ] && [ -n "$body" ] && config=$(echo "$body" | jq -r '.config // empty' 2>/dev/null)
    result=$(assign_slot "$config" 2>/dev/null)
    if echo "$result" | jq -e '.error' >/dev/null 2>&1; then
      send 400 "Bad Request" "$result"
    else
      send 200 "OK" "$result"
    fi
    ;;
  "GET /configs")
    json="["
    first=true
    while IFS= read -r c; do
      [ -z "$c" ] && continue
      [ "$first" = true ] && first=false || json+=","
      json+="\"${c}\""
    done < <(list_configs)
    json+="]"
    send 200 "OK" "$json"
    ;;
  *)
    if [ "$method" = "POST" ] && [[ "$path_only" =~ ^/slots/([0-9]+)/switch$ ]]; then
      slot_id="${BASH_REMATCH[1]}"
      if [ ! -f "${STATE_DIR}/slot-${slot_id}.json" ]; then
        send 404 "Not Found" '{"error":"Slot not found"}'
      else
        config=$(get_param "config")
        [ -z "$config" ] && [ -n "$body" ] && config=$(echo "$body" | jq -r '.config // empty' 2>/dev/null)
        if [ -z "$config" ]; then
          send 400 "Bad Request" '{"error":"Missing config parameter"}'
        else
          config_path="${VPN_CONFIG_DIR}/${config}.conf"
          if [ ! -f "$config_path" ]; then
            send 400 "Bad Request" "{\"error\":\"Config not found: ${config}\"}"
          else
            acquire_lock || { send 500 "Internal Server Error" '{"error":"Lock failed"}'; exit 1; }
            if reconfig_slot "$slot_id" "$config_path" 2>/dev/null; then
              release_lock
              ip_ns="10.200.${slot_id}.2"
              send 200 "OK" "{\"slotId\":${slot_id},\"config\":\"${config}\",\"socksProxy\":\"${ip_ns}:1080\"}"
            else
              release_lock
              send 500 "Internal Server Error" '{"error":"Failed to reconfigure VPN slot"}'
            fi
          fi
        fi
      fi
    elif [ "$method" = "POST" ] && [[ "$path_only" =~ ^/slots/([0-9]+)/reconnect$ ]]; then
      slot_id="${BASH_REMATCH[1]}"
      if [ ! -f "${STATE_DIR}/slot-${slot_id}.json" ]; then
        send 404 "Not Found" '{"error":"Slot not found"}'
      else
        acquire_lock || { send 500 "Internal Server Error" '{"error":"Lock failed"}'; exit 1; }
        if reconnect_slot "$slot_id" 2>/dev/null; then
          release_lock
          new_data=$(cat "${STATE_DIR}/slot-${slot_id}.json" 2>/dev/null)
          send 200 "OK" "$new_data"
        else
          release_lock
          send 500 "Internal Server Error" '{"error":"Failed to reconnect VPN slot"}'
        fi
      fi
    elif [ "$method" = "DELETE" ] && [[ "$path_only" =~ ^/slots/([0-9]+)$ ]]; then
      slot_id="${BASH_REMATCH[1]}"
      if [ -f "${STATE_DIR}/slot-${slot_id}.json" ]; then
        destroy_slot "$slot_id" 2>/dev/null
        send 200 "OK" '{"ok":true}'
      else
        send 404 "Not Found" '{"error":"Slot not found"}'
      fi
    else
      send 404 "Not Found" '{"error":"Not found"}'
    fi
    ;;
esac
HANDLER
chmod +x "$HANDLER_SCRIPT"

exec socat TCP-LISTEN:${VPN_API_PORT},bind=127.0.0.1,reuseaddr,fork EXEC:"bash $HANDLER_SCRIPT"
