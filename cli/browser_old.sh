#!/bin/bash

# Browser API Interactive CLI with Session-Based Commands
# A comprehensive command-line interface for controlling the browser API using sessions

# Load environment variables from .env file if it exists
if [ -f "$(dirname "$(dirname "$0")")/.env" ]; then
    set -a  # automatically export all variables
    source "$(dirname "$(dirname "$0")")/.env"
    set +a
fi

# Configuration
API_BASE_URL="${API_URL:-http://localhost:9941}"
SESSION_ID=""
VERBOSE="${VERBOSE:-false}"

# Content storage for save functionality
LAST_CONTENT=""
LAST_SUGGESTED_FILENAME=""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m' # No Color
BOLD='\033[1m'
DIM='\033[2m'

# Command history for readline
HISTFILE=~/.browser_cli_history
HISTSIZE=1000

# Helper functions
print_header() {
    echo -e "${BOLD}${BLUE}Browser API CLI - Session Based${NC}"
}

print_success() {
    echo -e "${GREEN}✓${NC} $1"
}

print_error() {
    echo -e "${RED}✗${NC} $1"
}

print_info() {
    echo -e "${BLUE}ℹ${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}⚠${NC} $1"
}

# Check if we're in non-interactive mode
is_non_interactive() {
    # Check if we have command line arguments (set during main function)
    [ "${NON_INTERACTIVE_MODE:-false}" = "true" ]
}

# Update SESSION_ID from API response if present
update_session_from_response() {
    local response="$1"
    new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
    if [ -n "$new_session_id" ]; then
        SESSION_ID="$new_session_id"
    fi
}

# Generic function for displaying content with save hint
display_content_with_save_hint() {
    local content="$1"
    local suggested_filename="$2"
    local content_type="${3:-text}"
    
    if [ -z "$content" ]; then
        print_error "No content available"
        return 1
    fi
    
    # Store content for save functionality
    LAST_CONTENT="$content"
    LAST_SUGGESTED_FILENAME="$suggested_filename"
    
    if is_non_interactive; then
        # Non-interactive mode: output full content
        echo "$content"
        return 0
    fi
    
    # Interactive mode: show preview with save hint
    echo -e "\n${CYAN}=== Content Preview ===${NC}"
    if [ "$content_type" = "json" ]; then
        echo "$content" | python3 -m json.tool 2>/dev/null | head -n 20 || echo "$content" | head -n 20
    else
        echo "$content" | head -n 20
    fi
    
    # Show size info and save hint
    content_size=$(echo -n "$content" | wc -c)
    content_lines=$(echo "$content" | wc -l)
    echo -e "\n${DIM}Total: ${content_lines} lines, ${content_size} bytes${NC}"
    echo -e "${YELLOW}Press Ctrl+R to save to file${NC}"
    
    return 0
}

show_error_details() {
    local response=$1
    # Try to extract error message from JSON response
    local error_msg=$(echo "$response" | grep -o '"error":"[^"]*' | cut -d'"' -f4)
    if [ -n "$error_msg" ]; then
        echo -e "${RED}Error: ${error_msg}${NC}"
    else
        # Show full response if can't parse error
        echo -e "${RED}Response: ${response}${NC}"
    fi
}

# API request function with session support
api_request() {
    local method=$1
    local endpoint=$2
    local data=$3
    local query_params=$4
    
    local url="${API_BASE_URL}${endpoint}"
    
    # Add query parameters if provided
    if [ -n "$query_params" ]; then
        url="${url}?${query_params}"
    fi
    
    # Show verbose curl command if verbose mode is enabled
    if [ "$VERBOSE" = true ]; then
        if [ "$method" = "GET" ] || [ "$method" = "DELETE" ]; then
            echo -e "${DIM}→ curl -X $method '$url'${NC}" >&2
        else
            echo -e "${DIM}→ curl -X $method '$url' -H 'Content-Type: application/json' -d '$data'${NC}" >&2
        fi
    fi
    
    local response
    local http_code
    
    if [ "$method" = "GET" ] || [ "$method" = "DELETE" ]; then
        response=$(curl -s -w "\n__HTTP_CODE__%{http_code}" -X "$method" "$url" 2>/dev/null)
    else
        response=$(curl -s -w "\n__HTTP_CODE__%{http_code}" -X "$method" "$url" \
            -H "Content-Type: application/json" \
            -d "$data" 2>/dev/null)
    fi
    
    # Extract HTTP code and response body
    http_code=$(echo "$response" | grep "__HTTP_CODE__" | sed 's/.*__HTTP_CODE__//')
    response=$(echo "$response" | sed '/__HTTP_CODE__/d')
    
    # Show verbose response if verbose mode is enabled
    if [ "$VERBOSE" = true ]; then
        echo -e "${DIM}← HTTP $http_code${NC}" >&2
        # Filter out stack trace from error responses for cleaner output
        filtered_response=$(echo "$response" | python3 -c "
import sys, json
try:
    data = json.load(sys.stdin)
    if 'details' in data:
        del data['details']
    print(json.dumps(data))
except:
    print(sys.stdin.read().strip())
" 2>/dev/null || echo "$response")
        echo -e "${DIM}← ${filtered_response}${NC}" >&2
    fi
    
    # Check for curl errors
    if [ -z "$response" ] && [ -z "$http_code" ]; then
        echo "{\"success\":false,\"error\":\"Connection failed to $API_BASE_URL\"}"
        return 1
    fi
    
    # Check HTTP status code
    if [ "$http_code" != "200" ] && [ "$http_code" != "201" ]; then
        if [ -z "$response" ]; then
            response="{\"success\":false,\"error\":\"HTTP $http_code\"}"
        fi
    fi
    
    echo "$response"
}

# Session-aware API request - adds sessionId to request body
session_request() {
    local method=$1
    local endpoint=$2
    local extra_data=$3
    
    local data="{}"
    if [ -n "$SESSION_ID" ]; then
        data="{\"sessionId\":\"$SESSION_ID\""
        if [ -n "$extra_data" ]; then
            # Remove the opening brace from extra_data and merge
            extra_data_content=$(echo "$extra_data" | sed 's/^{//')
            data="${data},${extra_data_content}"
        else
            data="${data}}"
        fi
    else
        if [ -n "$extra_data" ]; then
            data="$extra_data"
        fi
    fi
    
    api_request "$method" "$endpoint" "$data"
}

# Command implementations
cmd_help() {
    echo -e "${BOLD}${CYAN}Available Commands (Session-Based):${NC}"
    echo
    echo -e "${BOLD}Session Management:${NC}"
    echo -e "  ${CYAN}sessions${NC}      - List all active sessions"
    echo -e "  ${CYAN}session${NC} <id>  - Switch to session (or set sessionId for next commands)"
    echo -e "  ${CYAN}close${NC} [sessionId]    - Close current session or specified session"
    echo -e "  ${CYAN}close_all${NC}      - Close all active sessions"
    echo
    echo -e "${BOLD}Navigation (Auto-creates session if none):${NC}"
    # echo -e "  ${CYAN}navigate${NC} <url> [sessionId] - Navigate to URL"
    echo -e "  ${CYAN}nav${NC} <url> [sessionId]      - Navigate to URL"
    echo -e "  ${CYAN}open${NC} <url>                 - Create new session and navigate to URL"
    # echo -e "  ${CYAN}scrollDown${NC} [px] [sessionId] - Scroll down (default 500px)"
    # echo -e "  ${CYAN}scrollUp${NC} [px] [sessionId]   - Scroll up (default 500px)"
    echo -e "  ${CYAN}sd${NC} [px] [sessionId]        - Scroll down (default 500px)"
    echo -e "  ${CYAN}su${NC} [px] [sessionId]        - Scroll up (default 500px)"
    echo -e "  ${CYAN}back${NC} [sessionId]           - Go back in browser history"
    echo -e "  ${CYAN}forward${NC} [sessionId]        - Go forward in browser history"
    echo
    echo -e "${BOLD}Interaction:${NC}"
    echo -e "  ${CYAN}click${NC} <selector> [sessionId]  - Click element by selector"
    echo -e "  ${CYAN}click_at${NC} <x> <y> [sessionId]   - Click at viewport coordinates"
    echo -e "  ${CYAN}click_screen${NC} <x> <y>          - Click at screen coordinates (system)"
    echo -e "  ${CYAN}click_overlay${NC} <num> [sessionId] - Click overlay element by number"
    echo -e "  ${CYAN}type${NC} <text> [sessionId]        - Type text with emulation"
    echo -e "  ${CYAN}key${NC} <keys> [sessionId]         - Press key combination"
    echo -e "  ${CYAN}screenshot${NC} [file] [sessionId]  - Take screenshot"
    echo -e "  ${CYAN}ss${NC} [file] [sessionId]         - Shortcut for screenshot"
    echo -e "  ${CYAN}overlay${NC} [on|off] [sessionId]  - Toggle element overlay"
    echo
    echo -e "${BOLD}Content:${NC}"
    echo -e "  ${CYAN}html${NC} [selector] [sessionId]   - Get HTML content"
    echo -e "  ${CYAN}markdown${NC} [sel] [sessionId]    - Get Markdown content"
    echo -e "  ${CYAN}text${NC} [selector] [sessionId]   - Get text content"
    echo -e "  ${CYAN}links${NC} [selector] [sessionId]  - Get links in markdown format"
    echo -e "  ${CYAN}metadata${NC} [sessionId]          - Get page metadata"
    echo
    echo -e "${BOLD}Search:${NC}"
    echo -e "  ${CYAN}search${NC} <query> [engine] [sessionId] - Search using Google, DuckDuckGo, or Bing"
    echo
    echo -e "${BOLD}System Control:${NC}"
    echo -e "  ${CYAN}sys_move${NC} <x> <y>   - Move sys mouse"
    echo -e "  ${CYAN}sys_click${NC} [x] [y]  - Click sys mouse"
    echo -e "  ${CYAN}sys_type${NC} <text>    - Type text"
    echo -e "  ${CYAN}sys_key${NC} <keys>     - Press key combination"
    echo -e "  ${CYAN}sys_pos${NC}            - Get mouse position"
    echo -e "  ${CYAN}sys_screen${NC} [size]  - Get/set screen (e.g., 1920x1080)"
    echo
    echo -e "${BOLD}System:${NC}"
    echo -e "  ${CYAN}status${NC}        - API and session status"
    echo -e "  ${CYAN}restart${NC}       - Restart browser"
    echo -e "  ${CYAN}clear_cache${NC}    - Clear browser cache, cookies, and storage"
    echo -e "  ${CYAN}verbose${NC}       - Toggle verbose mode"
    echo -e "  ${CYAN}clear${NC}         - Clear screen"
    echo -e "  ${CYAN}exit${NC}          - Exit CLI"
    echo -e "  ${CYAN}quit${NC}          - Exit CLI"
    echo -e "  ${CYAN}help${NC}          - Show this help"
    echo -e "  ${CYAN}?${NC}             - Show this help"
    echo
    echo -e "${DIM}Note: Commands automatically create sessions. Each command returns sessionId.${NC}"
    echo -e "${DIM}Tip: Press TAB for command completion or Ctrl+R to save content${NC}"
}

cmd_list_sessions() {
    response=$(api_request "GET" "/sessions")
    
    if echo "$response" | grep -q '"success":true'; then
        total=$(echo "$response" | grep -o '"total":[0-9]*' | cut -d':' -f2 || echo "0")
        echo -e "Sessions: ${GREEN}$total${NC}"
        
        # Parse and display sessions
        echo "$response" | grep -o '"id":"[^"]*' | cut -d'"' -f4 | while read -r session; do
            if [ "$session" = "$SESSION_ID" ]; then
                echo -e "  ${GREEN}→${NC} $session ${YELLOW}(current)${NC}"
            else
                echo -e "    $session"
            fi
        done
    else
        print_error "Failed to list sessions"
        show_error_details "$response"
    fi
}

cmd_use_session() {
    local session_id=$1
    
    if [ -z "$session_id" ]; then
        # No argument provided - create a new session
        print_info "Creating new session..."
        
        # Create session by navigating without specifying sessionId (auto-create)
        local data="{\"url\":\"https://example.com\"}"
        response=$(api_request "POST" "/navigate" "$data")
        
        if echo "$response" | grep -q '"success":true'; then
            new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
            if [ -n "$new_session_id" ]; then
                SESSION_ID="$new_session_id"
                print_success "Created new session: $SESSION_ID"
            else
                print_error "Failed to extract session ID from response"
                show_error_details "$response"
            fi
        else
            print_error "Failed to create new session"
            show_error_details "$response"
        fi
        return
    fi
    
    # Check if session exists first
    response=$(api_request "GET" "/sessions/$session_id")
    
    if echo "$response" | grep -q '"success":true'; then
        # Session exists, switch to it
        SESSION_ID="$session_id"
        print_success "Switched to session: $SESSION_ID"
    else
        # Session doesn't exist, create it
        print_info "Session $session_id not found, creating it..."
        local data="{\"url\":\"data:text/html,<html><body>Session $session_id</body></html>\",\"sessionId\":\"$session_id\"}"
        response=$(api_request "POST" "/navigate" "$data")
        
        if echo "$response" | grep -q '"success":true'; then
            new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
            if [ -n "$new_session_id" ]; then
                SESSION_ID="$new_session_id"
            else
                SESSION_ID="$session_id"
            fi
            print_success "Created and switched to session: $SESSION_ID"
        else
            print_error "Failed to create session $session_id"
            show_error_details "$response"
        fi
    fi
}

cmd_close_session() {
    local session_id=${1:-$SESSION_ID}
    
    if [ -z "$session_id" ]; then
        print_error "No session specified and no current session"
        return
    fi
    
    print_info "Closing session $session_id..."
    response=$(api_request "DELETE" "/sessions/$session_id")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Session closed: $session_id"
        # Clear current session if we closed it
        if [ "$session_id" = "$SESSION_ID" ]; then
            SESSION_ID=""
        fi
    else
        print_error "Failed to close session $session_id"
        show_error_details "$response"
    fi
}

cmd_close_all_sessions() {
    print_info "Getting list of all sessions..."
    response=$(api_request "GET" "/sessions")
    
    if ! echo "$response" | grep -q '"success":true'; then
        print_error "Failed to get session list"
        show_error_details "$response"
        return
    fi
    
    # Extract session IDs
    session_ids=$(echo "$response" | grep -o '"id":"[^"]*' | cut -d'"' -f4)
    
    if [ -z "$session_ids" ]; then
        print_info "No active sessions to close"
        return
    fi
    
    total_sessions=$(echo "$session_ids" | wc -l)
    print_info "Closing $total_sessions sessions..."
    
    closed_count=0
    failed_count=0
    
    while IFS= read -r session_id; do
        if [ -n "$session_id" ]; then
            response=$(api_request "DELETE" "/sessions/$session_id")
            if echo "$response" | grep -q '"success":true'; then
                closed_count=$((closed_count + 1))
                print_success "Closed session: $session_id"
            else
                failed_count=$((failed_count + 1))
                print_error "Failed to close session: $session_id"
            fi
        fi
    done <<< "$session_ids"
    
    # Clear current session
    SESSION_ID=""
    
    if [ $failed_count -eq 0 ]; then
        print_success "Successfully closed all $closed_count sessions"
    else
        print_warning "Closed $closed_count sessions, failed to close $failed_count sessions"
    fi
}

cmd_navigate() {
    local url=$1
    local session_id=${2:-$SESSION_ID}
    
    if [ -z "$url" ]; then
        echo -e "${YELLOW}Usage: navigate <url> [sessionId]${NC}"
        return
    fi
    
    # Escape URL for JSON
    url=$(echo "$url" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g')
    local data="{\"url\":\"$url\""
    
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/navigate" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Extract and update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        print_success "→ $url (session: $SESSION_ID)"
    else
        print_error "Navigation failed"
        show_error_details "$response"
    fi
}

cmd_open() {
    local url=$1
    
    if [ -z "$url" ]; then
        echo -e "${YELLOW}Usage: open <url>${NC}"
        echo -e "${DIM}Creates a new session and navigates to the URL${NC}"
        return
    fi
    
    print_info "Creating new session and navigating to $url..."
    
    # Generate a unique session ID
    local session_id="sess_$(date +%s | tail -c 6)$(shuf -i 100-999 -n 1)"
    
    # Escape URL for JSON
    url=$(echo "$url" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g')
    local data="{\"url\":\"$url\",\"sessionId\":\"$session_id\"}"
    
    response=$(api_request "POST" "/navigate" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Extract and update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        else
            SESSION_ID="$session_id"
        fi
        print_success "→ $url (new session: $SESSION_ID)"
    else
        print_error "Failed to open URL in new session"
        show_error_details "$response"
    fi
}

cmd_scroll() {
    local direction=$1
    local amount=${2:-500}
    local session_id=${3:-$SESSION_ID}
    
    local endpoint="/scroll/${direction}"  # Use new endpoint format
    local data="{\"amount\":$amount"
    
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "$endpoint" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        print_success "Scroll $direction ${amount}px (session: $SESSION_ID)"
    else
        print_error "Scroll failed"
        show_error_details "$response"
    fi
}

cmd_back() {
    local session_id=${1:-$SESSION_ID}
    
    local data="{}"

    if [ -n "$session_id" ]; then
        data="{\"sessionId\":\"$session_id\"}"
    fi
    
    response=$(api_request "POST" "/back" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        
        # Extract current URL if available
        current_url=$(echo "$response" | grep -o '"url":"[^"]*' | cut -d'"' -f4)
        if [ -n "$current_url" ]; then
            print_success "← Back to: $current_url (session: $SESSION_ID)"
        else
            print_success "← Navigated back (session: $SESSION_ID)"
        fi
    else
        print_error "Back navigation failed"
        show_error_details "$response"
    fi
}

cmd_forward() {
    local session_id=${1:-$SESSION_ID}
    
    local data="{"
    if [ -n "$session_id" ]; then
        data="${data}\"sessionId\":\"$session_id\"}"
    fi
    data="${data}}"
    
    response=$(api_request "POST" "/forward" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        
        # Extract current URL if available
        current_url=$(echo "$response" | grep -o '"url":"[^"]*' | cut -d'"' -f4)
        if [ -n "$current_url" ]; then
            print_success "→ Forward to: $current_url (session: $SESSION_ID)"
        else
            print_success "→ Navigated forward (session: $SESSION_ID)"
        fi
    else
        print_error "Forward navigation failed"
        show_error_details "$response"
    fi
}

cmd_click() {
    local input=$1
    local session_id=${2:-$SESSION_ID}
    
    if [ -z "$input" ]; then
        echo -e "${YELLOW}Usage: click <target> [sessionId]${NC}"
        echo -e "${DIM}  Single digit (1-9): click overlay element${NC}"
        echo -e "${DIM}  Coordinates (x,y): click at pixel position${NC}"  
        echo -e "${DIM}  CSS selector: click element by selector${NC}"
        echo -e "${DIM}  Text: search for link containing text${NC}"
        return
    fi
    
    # Determine click type based on input format
    
    # 1. Check if it's a single digit (overlay click)
    if [[ "$input" =~ ^[0-9]+$ ]] && [ ${#input} -le 2 ]; then
        cmd_click_overlay "$input" "$session_id"
        return
    fi
    
    # 2. Check if it's coordinates (x,y format)
    if [[ "$input" =~ ^[0-9]+,[0-9]+$ ]]; then
        local x="${input%,*}"
        local y="${input#*,}"
        cmd_click_at "$x" "$y" "$session_id"
        return
    fi
    
    # 3. Check if it's a CSS selector (contains CSS selector characters or looks like HTML tag)
    if [[ "$input" =~ [\#\.\[\]:] ]] || [[ "$input" =~ ^[a-z][a-z0-9]*$ ]]; then
        # Looks like a CSS selector, use clickElement
        local data="{\"selector\":\"$input\""
        if [ -n "$session_id" ]; then
            data="${data},\"sessionId\":\"$session_id\"}"
        else
            data="${data}}"
        fi
        
        response=$(api_request "POST" "/click/element" "$data")
        
        if echo "$response" | grep -q '"success":true'; then
            new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
            if [ -n "$new_session_id" ]; then
                SESSION_ID="$new_session_id"
            fi
            print_success "Clicked element: $input (session: $SESSION_ID)"
        else
            print_error "Click element failed"
            show_error_details "$response"
        fi
        return
    fi
    
    # 4. Default: treat as link text, create a selector for it
    local link_selector="a:contains('$input')"
    local data="{\"selector\":\"$link_selector\""
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/click/element" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        print_success "Clicked link: $input (session: $SESSION_ID)"
    else
        # If link search fails, try generic element containing text
        local text_selector="*:contains('$input')"
        local fallback_data="{\"selector\":\"$text_selector\""
        if [ -n "$session_id" ]; then
            fallback_data="${fallback_data},\"sessionId\":\"$session_id\"}"
        else
            fallback_data="${fallback_data}}"
        fi
        
        fallback_response=$(api_request "POST" "/click/element" "$fallback_data")
        
        if echo "$fallback_response" | grep -q '"success":true'; then
            new_session_id=$(echo "$fallback_response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
            if [ -n "$new_session_id" ]; then
                SESSION_ID="$new_session_id"
            fi
            print_success "Clicked element containing: $input (session: $SESSION_ID)"
        else
            print_error "Click failed - could not find element with text: $input"
            show_error_details "$response"
        fi
    fi
}

cmd_click_at() {
    local x=$1
    local y=$2
    local session_id=${3:-$SESSION_ID}
    
    if [ -z "$x" ] || [ -z "$y" ]; then
        echo -e "${YELLOW}Usage: click_at <x> <y> [sessionId]${NC}"
        return
    fi
    
    print_info "Clicking at ($x, $y)..."
    local data="{\"x\":$x,\"y\":$y"
    
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/click/viewport" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        print_success "Clicked at coordinates (session: $SESSION_ID)"
    else
        print_error "Click failed"
        show_error_details "$response"
    fi
}

cmd_screenshot() {
    local arg1="$1"
    local arg2="$2"
    local custom_filename=""
    local session_id=""
    local fullpage="false"
    
    # Parse arguments - could be [filename] [sessionId] or [sessionId] only
    if [[ "$arg1" =~ ^sess_ ]]; then
        # First arg is sessionId
        session_id="$arg1"
        custom_filename="$arg2"
    else
        # First arg is filename (or empty)
        custom_filename="$arg1"
        if [[ "$arg2" =~ ^sess_ ]]; then
            session_id="$arg2"
        fi
    fi
    
    # Use current session if no session specified
    session_id=${session_id:-$SESSION_ID}
    
    local data="{\"fullPage\":$fullpage"
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/screenshot" "$data")
    
    if echo "$response" | grep -q '"screenshot":"data:image'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        
        timestamp=$(date +%Y%m%d_%H%M%S)
        
        # Use custom filename if provided, otherwise generate one
        if [ -n "$custom_filename" ]; then
            # Add .png extension if not present
            if [[ ! "$custom_filename" == *".png" ]]; then
                filename="${custom_filename}.png"
            else
                filename="$custom_filename"
            fi
        else
            filename="screenshot_${timestamp}.png"
        fi
        
        # Extract base64 image data
        image_data=$(echo "$response" | grep -o '"screenshot":"[^"]*' | cut -d'"' -f4 | cut -d',' -f2)
        
        # Store screenshot data for save functionality
        LAST_CONTENT="$image_data"
        LAST_SUGGESTED_FILENAME="$filename"
        
        if is_non_interactive; then
            # Non-interactive mode: save automatically and output filename
            echo "$image_data" | base64 -d > "$filename"
            echo "$filename"
        else
            # Interactive mode: show info and save hint
            echo -e "\n${CYAN}=== Screenshot Captured ===${NC}"
            echo -e "${DIM}Type: PNG image"
            echo -e "Session: $SESSION_ID${NC}"
            echo -e "${YELLOW}Press Ctrl+R to save screenshot${NC}"
            print_success "📷 Screenshot ready: $filename"
        fi
    else
        print_error "Screenshot failed"
        show_error_details "$response"
    fi
}

cmd_overlay() {
    local state=$1
    local session_id=${2:-$SESSION_ID}
    local show_value="true"
    
    if [ "$state" = "off" ]; then
        show_value="false"
    elif [ "$state" = "on" ]; then
        show_value="true"
    elif [[ "$state" =~ ^sess_ ]]; then
        # First argument is session ID
        session_id="$state"
        show_value="true"
    fi
    
    local data="{\"show\":$show_value"
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/overlay" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        elements=$(echo "$response" | grep -o '"elementsLabeled":[0-9]*' | cut -d':' -f2 || echo "0")
        print_success "Overlay updated ($elements elements labeled) (session: $SESSION_ID)"
    else
        print_error "Overlay toggle failed"
        show_error_details "$response"
    fi
}

cmd_click_overlay() {
    local number=$1
    local session_id=${2:-$SESSION_ID}
    
    if [ -z "$number" ]; then
        echo -e "${YELLOW}Usage: click_overlay <number> [sessionId]${NC}"
        echo -e "${DIM}Example: click_overlay 1${NC}"
        return
    fi
    
    print_info "Clicking overlay element $number..."
    local data="{\"number\":\"$number\""
    
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/click/click-overlay" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        print_success "Clicked overlay element $number (session: $SESSION_ID)"
    else
        print_error "Click overlay failed"
        show_error_details "$response"
    fi
}

cmd_search() {
    local query="$1"
    local engine="${2:-google}"
    local session_id="$3"
    
    # Check if second argument is session ID instead of engine
    if [[ "$engine" =~ ^sess_ ]]; then
        session_id="$engine"
        engine="google"
    fi
    
    session_id=${session_id:-$SESSION_ID}
    
    if [ -z "$query" ]; then
        echo -e "${YELLOW}Usage: search <query> [engine] [sessionId]${NC}"
        echo -e "${DIM}Engines: google (default), duckduckgo, bing${NC}"
        return
    fi
    
    if ! is_non_interactive; then
        print_info "Searching for: $query (engine: $engine)..."
    fi
    
    # Escape query for JSON
    query=$(echo "$query" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g')
    
    local data="{\"search\":\"$query\",\"engine\":\"$engine\""
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/search" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        
        if ! is_non_interactive; then
            print_success "Search completed (session: $SESSION_ID)"
        fi
        
        # Extract markdown
        markdown=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['search']['markdown'])" 2>/dev/null)
        
        if [ -n "$markdown" ]; then
            timestamp=$(date +%Y%m%d_%H%M%S)
            filename="search_${timestamp}.md"
            display_content_with_save_hint "$markdown" "$filename" "text"
        else
            print_error "No results found"
        fi
    else
        print_error "Search failed"
        show_error_details "$response"
    fi
}

cmd_get_content() {
    local format=$1
    local selector="$2"
    local session_id="$3"
    
    # Check if selector is actually a session ID
    if [[ "$selector" =~ ^sess_ ]]; then
        session_id="$selector"
        selector=""
    fi
    
    session_id=${session_id:-$SESSION_ID}
    
    local endpoint=""
    case $format in
        "html") endpoint="/get/html" ;;
        "markdown") endpoint="/get/markdown" ;;
        "text") endpoint="/get/text" ;;
        "links") endpoint="/get/links" ;;
        "metadata") endpoint="/get/metadata" ;;
    esac
    
    local data="{"
    if [ -n "$selector" ]; then
        data="${data}\"selector\":\"$selector\""
        if [ -n "$session_id" ]; then
            data="${data},\"sessionId\":\"$session_id\"}"
        fi
    else
        if [ -n "$session_id" ]; then
            data="${data}\"sessionId\":\"$session_id\""
        fi
    fi
    data="${data}}"
    
    response=$(api_request "POST" "$endpoint" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        # Update session ID
        new_session_id=$(echo "$response" | grep -o '"sessionId":"[^"]*' | cut -d'"' -f4)
        if [ -n "$new_session_id" ]; then
            SESSION_ID="$new_session_id"
        fi
        
        timestamp=$(date +%Y%m%d_%H%M%S)
        
        # Determine file extension
        local file_ext="$format"
        if [ "$format" = "metadata" ]; then
            file_ext="json"
        elif [ "$format" = "links" ]; then
            file_ext="md"
        fi
        
        filename="content_${timestamp}.${file_ext}"
        
        # Extract content based on format
        local content=""
        case $format in
            "html")
                content=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['html'])" 2>/dev/null)
                ;;
            "markdown")
                content=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['markdown'])" 2>/dev/null)
                ;;
            "text")
                content=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['text'])" 2>/dev/null)
                ;;
            "links")
                content=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['markdown'])" 2>/dev/null)
                link_count=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['count'])" 2>/dev/null || echo "?")
                print_info "Found $link_count links (session: $SESSION_ID)"
                ;;
            "metadata")
                content=$(echo "$response" | python3 -c "import sys, json; print(json.dumps(json.load(sys.stdin)['metadata'], indent=2))" 2>/dev/null)
                ;;
        esac
        
        # Use the generic display function with save hint
        local content_type="text"
        if [ "$format" = "metadata" ]; then
            content_type="json"
        fi
        
        display_content_with_save_hint "$content" "$filename" "$content_type"
    else
        print_error "Failed to get content"
        show_error_details "$response"
    fi
}

# System commands remain the same (they don't use sessions)
cmd_sys_move() {
    local x=$1
    local y=$2
    if [ -z "$x" ] || [ -z "$y" ]; then
        echo -e "${YELLOW}Usage: sysmove <x> <y>${NC}"
        return
    fi
    
    print_info "Moving mouse to ($x, $y)..."
    response=$(api_request "POST" "/system/mouse/move" "{\"x\":$x,\"y\":$y}")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Mouse moved"
    else
        print_error "Mouse move failed"
        show_error_details "$response"
    fi
}

cmd_sys_click() {
    local x=$1
    local y=$2
    
    local data="{\"button\":1,\"clicks\":1"
    if [ -n "$x" ] && [ -n "$y" ]; then
        data="${data},\"x\":$x,\"y\":$y"
    fi
    data="${data}}"
    
    print_info "Clicking mouse..."
    response=$(api_request "POST" "/system/mouse/click" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Mouse clicked"
    else
        print_error "Mouse click failed"
        show_error_details "$response"
    fi
}

cmd_sys_type() {
    local text="$*"
    if [ -z "$text" ]; then
        echo -e "${YELLOW}Usage: sys_type <text>${NC}"
        return
    fi
    
    # Escape special characters for JSON
    text=$(echo "$text" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g')
    
    print_info "Typing text..."
    response=$(api_request "POST" "/system/keyboard/type" "{\"text\":\"$text\"}")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Text typed"
    else
        print_error "Type failed"
        show_error_details "$response"
    fi
}

cmd_type() {
    local session_id=""
    local text=""
    
    # Parse arguments - last arg might be sessionId if it starts with sess_
    local args=("$@")
    local last_arg="${args[-1]}"
    
    if [[ "$last_arg" =~ ^sess_ ]]; then
        session_id="$last_arg"
        # Remove last arg and join the rest as text
        unset 'args[-1]'
        text="${args[*]}"
    else
        text="$*"
        session_id=${SESSION_ID}
    fi
    
    if [ -z "$text" ]; then
        echo -e "${YELLOW}Usage: type <text> [sessionId]${NC}"
        echo -e "${DIM}Emulates human typing with random delays${NC}"
        return
    fi
    
    # Escape special characters for JSON
    text=$(echo "$text" | sed 's/\\/\\\\/g' | sed 's/"/\\"/g')
    
    print_info "Typing text with emulation..."
    local data="{\"text\":\"$text\",\"emulate\":true"
    
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/click/type" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Text typed"
        update_session_from_response "$response"
    else
        print_error "Type failed"
        show_error_details "$response"
    fi
}

cmd_key() {
    local keys="$1"
    local session_id=${2:-$SESSION_ID}
    
    if [ -z "$keys" ]; then
        echo -e "${YELLOW}Usage: key <keys> [sessionId]${NC}"
        echo -e "${DIM}Examples: key Return, key ctrl+c, key Tab${NC}"
        return
    fi
    
    print_info "Pressing keys: $keys..."
    local data="{\"keys\":\"$keys\""
    
    if [ -n "$session_id" ]; then
        data="${data},\"sessionId\":\"$session_id\"}"
    else
        data="${data}}"
    fi
    
    response=$(api_request "POST" "/click/key" "$data")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Keys pressed"
        update_session_from_response "$response"
    else
        print_error "Key press failed"
        show_error_details "$response"
    fi
}

cmd_click_screen() {
    local x=$1
    local y=$2
    
    if [ -z "$x" ] || [ -z "$y" ]; then
        echo -e "${YELLOW}Usage: click_screen <x> <y>${NC}"
        echo -e "${DIM}Click at screen coordinates (system-level)${NC}"
        return
    fi
    
    print_info "Clicking at screen position ($x, $y)..."
    response=$(api_request "POST" "/click/screen" "{\"x\":$x,\"y\":$y}")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Clicked at screen position"
    else
        print_error "Click failed"
        show_error_details "$response"
    fi
}

cmd_sys_key() {
    local keys=$1
    if [ -z "$keys" ]; then
        echo -e "${YELLOW}Usage: syskey <keys>${NC}"
        echo -e "${DIM}Example: syskey ctrl+c${NC}"
        return
    fi
    
    print_info "Pressing keys: $keys..."
    response=$(api_request "POST" "/system/keyboard/key" "{\"keys\":\"$keys\",\"repeat\":1}")
    
    if echo "$response" | grep -q '"success\":true'; then
        print_success "Keys pressed"
    else
        print_error "Key press failed"
        show_error_details "$response"
    fi
}

cmd_sys_position() {
    print_info "Getting mouse position..."
    response=$(api_request "GET" "/system/mouse/position")
    
    if echo "$response" | grep -q '"success":true'; then
        x=$(echo "$response" | grep -o '"x":[0-9]*' | cut -d':' -f2)
        y=$(echo "$response" | grep -o '"y":[0-9]*' | cut -d':' -f2)
        print_success "Mouse position: ($x, $y)"
    else
        print_error "Failed to get position"
        show_error_details "$response"
    fi
}

cmd_sys_screen() {
    local size="$1"
    
    if [ -z "$size" ]; then
        # Get current screen info
        print_info "Getting screen info..."
        response=$(api_request "GET" "/system/screen")
        
        if echo "$response" | grep -q '"success":true'; then
            sys_width=$(echo "$response" | grep -o '"system":{[^}]*' | grep -o '"width":[0-9]*' | cut -d':' -f2)
            sys_height=$(echo "$response" | grep -o '"system":{[^}]*' | grep -o '"height":[0-9]*' | cut -d':' -f2)
            vp_width=$(echo "$response" | grep -o '"viewport":{[^}]*' | grep -o '"width":[0-9]*' | cut -d':' -f2)
            vp_height=$(echo "$response" | grep -o '"viewport":{[^}]*' | grep -o '"height":[0-9]*' | cut -d':' -f2)
            print_success "System screen: ${sys_width}x${sys_height}"
            print_success "Browser viewport: ${vp_width}x${vp_height}"
        else
            print_error "Failed to get screen info"
            show_error_details "$response"
        fi
    else
        # Resize screen
        if [[ ! "$size" =~ ^[0-9]+x[0-9]+$ ]]; then
            print_error "Invalid size format. Use WIDTHxHEIGHT (e.g., 1920x1080)"
            return 1
        fi
        
        local width="${size%x*}"
        local height="${size#*x}"
        
        print_info "Resizing screen to ${width}x${height}..."
        response=$(api_request "POST" "/system/screen" "{\"width\":$width,\"height\":$height}")
        
        if echo "$response" | grep -q '"success":true'; then
            print_success "Screen resized to ${width}x${height}"
            print_warning "Note: Browser may need to be restarted for full effect"
        else
            print_error "Failed to resize screen"
            show_error_details "$response"
        fi
    fi
}

cmd_status() {
    response=$(api_request "GET" "/status")
    
    if echo "$response" | grep -q '"success":true'; then
        active=$(echo "$response" | grep -o '"activeTabs":[0-9]*' | cut -d':' -f2 || echo "0")
        max=$(echo "$response" | grep -o '"maxTabs":[0-9]*' | cut -d':' -f2 || echo "10")
        timeout=$(echo "$response" | grep -o '"inactivityTimeout":"[^"]*' | cut -d'"' -f4 || echo "unknown")
        
        echo -e "${GREEN}$active${NC}/$max sessions | timeout: $timeout | current: ${GREEN}${SESSION_ID:-none}${NC}"
    else
        print_error "Failed to get status"
        show_error_details "$response"
    fi
}

cmd_restart() {
    print_warning "This will restart the browser and close all sessions!"
    echo -n "Continue? (y/n): "
    read -r confirm
    
    if [ "$confirm" != "y" ]; then
        print_info "Cancelled"
        return
    fi
    
    print_info "Restarting browser..."
    response=$(api_request "POST" "/browser/restart")
    
    if echo "$response" | grep -q '"success":true'; then
        print_success "Browser restarted"
        SESSION_ID=""
    else
        print_error "Restart failed"
        show_error_details "$response"
    fi
}

cmd_clear_cache() {
    print_info "Clearing browser cache, cookies, and storage..."
    response=$(api_request "POST" "/browser/clear-cache")
    
    if echo "$response" | grep -q '"success":true'; then
        sessions_cleared=$(echo "$response" | grep -o '"tabsCleared":[0-9]*' | cut -d':' -f2 || echo "0")
        total_sessions=$(echo "$response" | grep -o '"totalTabs":[0-9]*' | cut -d':' -f2 || echo "0")
        print_success "Cache cleared for $sessions_cleared/$total_sessions sessions"
    else
        print_error "Failed to clear cache"
        show_error_details "$response"
    fi
}

cmd_verbose() {
    if [ "$VERBOSE" = true ]; then
        VERBOSE=false
        print_info "Verbose mode disabled"
    else
        VERBOSE=true
        print_info "Verbose mode enabled"
    fi
}

cmd_save() {
    local filename="$*"
    
    if [ -z "$LAST_CONTENT" ]; then
        print_error "No content to save. Use a command that generates content first (screenshot, html, markdown, etc.)"
        return 1
    fi
    
    # Use provided filename or suggested filename
    if [ -z "$filename" ]; then
        filename="$LAST_SUGGESTED_FILENAME"
    fi
    
    if [ -z "$filename" ]; then
        filename="saved_content_$(date +%Y%m%d_%H%M%S)"
    fi
    
    # Handle different content types
    if [[ "$LAST_SUGGESTED_FILENAME" == *".png" ]] && [[ ! "$filename" == *".png" ]]; then
        filename="$filename.png"
    fi
    
    # Save content
    if [[ "$LAST_SUGGESTED_FILENAME" == *".png" ]]; then
        # Save screenshot (base64 image data)
        echo "$LAST_CONTENT" | base64 -d > "$filename" 2>/dev/null
        if [ $? -eq 0 ]; then
            print_success "Screenshot saved: $filename"
        else
            print_error "Failed to save screenshot"
            return 1
        fi
    else
        # Save text content
        echo "$LAST_CONTENT" > "$filename"
        if [ $? -eq 0 ]; then
            print_success "Content saved: $filename"
        else
            print_error "Failed to save content"
            return 1
        fi
    fi
    
    # Clear saved content after successful save
    LAST_CONTENT=""
    LAST_SUGGESTED_FILENAME=""
}

# Command completion function
setup_completion() {
    # List of all commands
    BROWSER_COMMANDS=(
        "help" "?" "exit" "quit" "clear" "status" "verbose" "restart" "clear_cache"
        "sessions" "session" "close" "close_all"
        "nav" "open" "sd" "su" "back" "forward"
        "click" "click_at" "click_screen" "click_overlay" "type" "key" "screenshot" "ss" "overlay"
        "html" "markdown" "text" "links" "metadata"
        "search"
        "sys_move" "sys_click" "sys_type" "sys_key" "sys_pos" "sys_screen"
    )
    
    # Write commands to a file for readline
    printf '%s\n' "${BROWSER_COMMANDS[@]}" > /tmp/.browser_cli_completions
    
    # Configure readline for better experience
    bind 'set completion-ignore-case on' 2>/dev/null
    bind 'set show-all-if-ambiguous on' 2>/dev/null
    bind 'TAB: menu-complete' 2>/dev/null
}

# Process command
process_command() {
    local input="$1"
    
    # Skip empty input
    if [ -z "$input" ]; then
        return
    fi
    
    # Parse command and arguments
    local cmd=$(echo "$input" | awk '{print $1}')
    local args=$(echo "$input" | cut -d' ' -f2-)
    if [ "$args" = "$input" ]; then
        args=""
    fi
    
    case "$cmd" in
        "help"|"?")
            cmd_help
            ;;
        "exit"|"quit")
            print_info "Exiting..."
            exit 0
            ;;
        "clear")
            clear
            ;;
        "status")
            cmd_status
            ;;
        "verbose")
            cmd_verbose
            ;;
        "restart")
            cmd_restart
            ;;
        "clear_cache")
            cmd_clear_cache
            ;;
        "sessions")
            cmd_list_sessions
            ;;
        "session")
            cmd_use_session $args
            ;;
        "close")
            cmd_close_session $args
            ;;
        "close_all")
            cmd_close_all_sessions
            ;;
        "navigate"|"nav")
            cmd_navigate $args
            ;;
        "open")
            cmd_open $args
            ;;
        "scrollDown"|"sd")
            cmd_scroll "down" $args
            ;;
        "scrollUp"|"su")
            cmd_scroll "up" $args
            ;;
        "back")
            cmd_back $args
            ;;
        "forward")
            cmd_forward $args
            ;;
        "click")
            cmd_click $args
            ;;
        "click_at")
            cmd_click_at $args
            ;;
        "click_screen")
            cmd_click_screen $args
            ;;
        "click_overlay")
            cmd_click_overlay $args
            ;;
        "type")
            cmd_type $args
            ;;
        "key")
            cmd_key $args
            ;;
        "screenshot"|"ss")
            cmd_screenshot $args
            ;;
        "overlay")
            cmd_overlay $args
            ;;
        "html")
            cmd_get_content "html" $args
            ;;
        "markdown")
            cmd_get_content "markdown" $args
            ;;
        "text")
            cmd_get_content "text" $args
            ;;
        "links")
            cmd_get_content "links" $args
            ;;
        "metadata")
            cmd_get_content "metadata" $args
            ;;
        "search")
            cmd_search $args
            ;;
        "sys_move")
            cmd_sys_move $args
            ;;
        "sys_click")
            cmd_sys_click $args
            ;;
        "sys_type")
            cmd_sys_type $args
            ;;
        "sys_key")
            cmd_sys_key $args
            ;;
        "sys_pos")
            cmd_sys_position
            ;;
        "sys_screen")
            cmd_sys_screen $args
            ;;
        *)
            # If not a recognized command
            if [ -n "$input" ]; then
                print_error "Unknown command: $cmd"
                echo -e "${DIM}Type help for available commands${NC}"
            fi
            ;;
    esac
}

# Tab completion handler
_browser_tab_complete() {
    local current_word="$1"
    local matches=()
    
    # Find matching commands
    for cmd in "${BROWSER_COMMANDS[@]}"; do
        if [[ "$cmd" == "$current_word"* ]]; then
            matches+=("$cmd")
        fi
    done
    
    case ${#matches[@]} in
        0)
            # No matches
            return
            ;;
        1)
            # Single match - complete it
            echo -n "${matches[0]:${#current_word}}"
            ;;
        *)
            # Multiple matches - show them
            echo -e "\n${DIM}Available completions:${NC}"
            printf "  ${CYAN}%s${NC}\n" "${matches[@]}"
            ;;
    esac
}

# Main function
main() {
    # Check if arguments were passed for non-interactive mode
    if [ $# -gt 0 ]; then
        # Set global flag for non-interactive mode
        export NON_INTERACTIVE_MODE=true
        # Non-interactive mode - execute command and exit
        command="$1"
        shift
        process_command "$command $*"
        exit $?
    fi
    
    # Set interactive mode flag
    export NON_INTERACTIVE_MODE=false
    
    # Interactive mode
    print_header
    echo -e "${DIM}API: $API_BASE_URL | Type ${CYAN}help${DIM} for commands${NC}"
    
    # Setup completion
    setup_completion
    
    # Enable command history
    history -r "$HISTFILE" 2>/dev/null
    
    # Enable readline settings
    set +H  # Disable history expansion
    
    # Create custom completion for this session
    _browser_completion() {
        local input="$1"
        local matches=()
        
        for cmd in "${BROWSER_COMMANDS[@]}"; do
            if [[ "$cmd" == "$input"* ]]; then
                matches+=("$cmd")
            fi
        done
        
        if [ ${#matches[@]} -gt 0 ]; then
            echo -e "\n${DIM}Suggestions:${NC}"
            printf "  ${CYAN}%s${NC}\n" "${matches[@]}"
        fi
    }
    
    # Set up readline completion
    bind 'set completion-ignore-case on' 2>/dev/null
    bind 'set show-all-if-ambiguous on' 2>/dev/null
    
    # Create completion words file
    printf '%s\n' "${BROWSER_COMMANDS[@]}" > /tmp/.browser_completion_words
    
    # Tab completion function that works with read -e
    __complete_browser_command() {
        local current="$READLINE_LINE"
        local matches=()
        
        # Find matching commands
        for cmd in "${BROWSER_COMMANDS[@]}"; do
            if [[ "$cmd" == "$current"* ]]; then
                matches+=("$cmd")
            fi
        done
        
        if [ ${#matches[@]} -eq 1 ]; then
            # Single match - replace the line
            READLINE_LINE="${matches[0]}"
            READLINE_POINT=${#READLINE_LINE}
        elif [ ${#matches[@]} -gt 1 ]; then
            # Multiple matches - show them
            echo
            printf '  %s\n' "${matches[@]}"
            # Force readline to redraw
            return 1
        fi
        return 0
    }
    
    # Bind tab to our completion function and Ctrl+R to save
    bind -x '"\t": __complete_browser_command' 2>/dev/null
    bind -x '"\C-r": cmd_save' 2>/dev/null
    
    # Helper to show completions when needed
    show_completions() {
        local partial="$1"
        local matches=()
        
        for cmd in "${BROWSER_COMMANDS[@]}"; do
            if [[ "$cmd" == "$partial"* ]]; then
                matches+=("$cmd")
            fi
        done
        
        if [ ${#matches[@]} -gt 1 ]; then
            echo -e "${DIM}Suggestions:${NC}"
            printf '  %s\n' "${matches[@]}"
        fi
    }
    
    # Main loop
    while true; do
        # Create prompt with session name (max 9 chars)
        if [ -n "$SESSION_ID" ]; then
            # Extract last part of session ID for display (remove sess_ prefix and truncate)
            session_display="${SESSION_ID#sess_}"
            session_display="${session_display:0:9}"
            SIMPLE_PROMPT="${session_display}> "
        else
            SIMPLE_PROMPT="> "
        fi
        
        # Read input - readline handles the prompt protection
        if ! IFS= read -r -e -p "$SIMPLE_PROMPT" input; then
            echo
            break
        fi
        
        # Skip empty lines
        if [ -z "$input" ]; then
            continue
        fi
        
        # Check for partial command and show suggestions
        if [[ "$input" =~ ^[a-z]+$ ]] && ! [[ " ${BROWSER_COMMANDS[*]} " =~ " $input " ]]; then
            show_completions "$input"
        fi
        
        # Add to history
        history -s "$input" 2>/dev/null
        
        # Process the command
        process_command "$input"
    done
}

# Handle Ctrl+C gracefully
trap 'echo -e "\n${YELLOW}Use exit or quit to exit properly${NC}"; show_prompt' INT

# Save history on exit
trap 'history -w "$HISTFILE" 2>/dev/null' EXIT

# Run main function
main "$@"