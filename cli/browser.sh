#!/bin/bash

# Multi-Browser API Interactive CLI
# Command-line interface for controlling multiple browser instances

# Load environment variables from .env file if it exists
if [ -f "$(dirname "$(dirname "$0")")/.env" ]; then
    set -a  # automatically export all variables
    source "$(dirname "$(dirname "$0")")/.env"
    set +a
fi

# Configuration
API_BASE_URL="${API_URL:-http://localhost:9941}"
CURRENT_BROWSER=""
CURRENT_TAB=""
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
HISTFILE=~/.browser2_cli_history
HISTSIZE=1000

# Helper functions
print_header() {
    echo -e "${BOLD}${BLUE}Multi-Browser API CLI${NC}"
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
    [ "${NON_INTERACTIVE_MODE:-false}" = "true" ]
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
    echo -e "${YELLOW}Type 'save <filename>' to save to file${NC}"
    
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

# API request function
api_request() {
    local method=$1
    local endpoint=$2
    local data=$3
    
    local url="${API_BASE_URL}${endpoint}"
    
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
        echo -e "${DIM}← ${response}${NC}" >&2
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

# Browser-aware API request
browser_request() {
    local method=$1
    local action=$2
    local extra_data=$3
    
    if [ -z "$CURRENT_BROWSER" ]; then
        print_error "No browser selected. Use 'create <name>' or 'use <name>'"
        return 1
    fi
    
    local endpoint="/browsers/$CURRENT_BROWSER/$action"
    
    local data="{}"
    if [ -n "$CURRENT_TAB" ]; then
        data="{\"tabId\":\"$CURRENT_TAB\""
        if [ -n "$extra_data" ]; then
            # Remove the opening brace from extra_data and merge
            extra_data_content=$(echo "$extra_data" | sed 's/^{//')
            data="${data},${extra_data_content}"
        else
            data="${data}}"
        fi
    elif [ -n "$extra_data" ]; then
        data="$extra_data"
    fi
    
    api_request "$method" "$endpoint" "$data"
}

# Command implementations
cmd_help() {
    echo -e "${BOLD}${CYAN}Multi-Browser API Commands:${NC}"
    echo
    echo -e "${BOLD}Browser Management:${NC}"
    echo -e "  ${CYAN}browser${NC} <name> <activate>  - Switch to browser (creates if not exists, activate defaults to false)"
    echo -e "  ${CYAN}browsers${NC}                   - List all browsers"
    echo -e "  ${CYAN}close${NC} <name>               - Close browser"
    echo -e "  ${CYAN}restart${NC} <name>             - Restart browser"
    echo -e "  ${CYAN}clearData${NC} <name>           - Clear browser data"
    echo -e "  ${CYAN}status${NC} <name>              - Get browser status"
    echo
    echo -e "${BOLD}Tab Management:${NC}"
    echo -e "  ${CYAN}tabs${NC}                       - List tabs in current browser"
    echo -e "  ${CYAN}tab${NC} <id> <url> <activate>  - Switch to tab (creates if not exists, activates by default)"
    echo -e "  ${CYAN}closeTab${NC} <id>              - Close tab (use * to close all)"
    echo
    echo -e "${BOLD}Navigation:${NC}"
    echo -e "  ${CYAN}goto${NC} <url>                 - Navigate to URL"
    echo -e "  ${CYAN}back${NC}                       - Go back"
    echo -e "  ${CYAN}forward${NC}                    - Go forward"
    echo -e "  ${CYAN}sd${NC} <pixels>                - Scroll down"
    echo -e "  ${CYAN}su${NC} <pixels>                - Scroll up"
    echo -e "  ${CYAN}search${NC} <query> <engine>    - Search (engine: google/bing/duckduckgo/yahoo/brave, defaults to google)"
    echo
    echo -e "${BOLD}Interaction:${NC}"
    echo -e "  ${CYAN}click${NC} <x> <y>              - Click at viewport coordinates"
    echo -e "  ${CYAN}clickEl${NC} <selector>         - Click element"
    echo -e "  ${CYAN}clickLink${NC} <text>           - Click link by text"
    echo -e "  ${CYAN}clickOver${NC} <label>          - Click overlay label"
    echo -e "  ${CYAN}type${NC} <text>                - Type text"
    echo -e "  ${CYAN}key${NC} <key>                  - Press key"
    echo
    echo -e "${BOLD}Content Extraction:${NC}"
    echo -e "  ${CYAN}html${NC} <selector>            - Get HTML"
    echo -e "  ${CYAN}md${NC}                         - Get markdown"
    echo -e "  ${CYAN}text${NC}                       - Get text"
    echo -e "  ${CYAN}links${NC}                      - Get links"
    echo -e "  ${CYAN}meta${NC}                       - Get metadata"
    echo -e "  ${CYAN}ss${NC} <filename>              - Take screenshot"
    echo -e "  ${CYAN}overlay${NC}                    - Get overlay screenshot"
    echo
    echo -e "${BOLD}System Control:${NC}"
    echo -e "  ${CYAN}sysMove${NC} <x> <y>            - Move system mouse"
    echo -e "  ${CYAN}sysClick${NC} <x> <y>           - Click system mouse"
    echo -e "  ${CYAN}sysType${NC} <text>             - Type at system level"
    echo -e "  ${CYAN}sysKey${NC} <key>               - Press system key"
    echo -e "  ${CYAN}sysScreen${NC}                  - Take system screenshot"
    echo
    echo -e "${BOLD}Utilities:${NC}"
    echo -e "  ${CYAN}save${NC} <filename>            - Save last content to file"
    echo -e "  ${CYAN}verbose${NC}                    - Toggle verbose mode"
    echo -e "  ${CYAN}clear${NC}                      - Clear screen"
    echo -e "  ${CYAN}help${NC}                       - Show this help"
    echo -e "  ${CYAN}exit${NC}                       - Exit CLI"
    echo
    echo -e "${DIM}Tips:${NC}"
    echo -e "  ${DIM}• Press TAB for command autocomplete${NC}"
    echo -e "  ${DIM}• Use ↑/↓ arrow keys to navigate command history${NC}"
    echo
    echo -e "${DIM}Current browser: ${CURRENT_BROWSER:-none}${NC}"
    echo -e "${DIM}Current tab: ${CURRENT_TAB:-active}${NC}"
}

# Browser Management Commands
cmd_browser() {
    local name=$1
    local activate=${2:-false}

    if [ -z "$name" ]; then
        print_error "Usage: browser <name> [activate]"
        return 1
    fi

    # Check if browser exists
    response=$(api_request "GET" "/browsers/$name")

    if echo "$response" | grep -q '"browserId"'; then
        # Browser exists, switch to it (like 'use')
        CURRENT_BROWSER="$name"
        CURRENT_TAB=""

        # Activate browser window if requested
        if [ "$activate" = "true" ]; then
            activate_response=$(api_request "POST" "/system/window/activate" "{\"browserId\":\"$name\"}")
            if echo "$activate_response" | grep -q '"activated"'; then
                print_success "Switched to browser: $name (activated)"
            else
                print_success "Switched to browser: $name (activation failed)"
                [ "$VERBOSE" = true ] && show_error_details "$activate_response"
            fi
        else
            print_success "Switched to browser: $name"
        fi
    else
        # Browser doesn't exist, create it (like 'create')
        print_info "Browser '$name' not found, creating..."

        local data="{\"name\":\"$name\"}"
        response=$(api_request "POST" "/browsers" "$data")

        if echo "$response" | grep -q '"browserId"'; then
            print_success "Created browser: $name"
            CURRENT_BROWSER="$name"
            CURRENT_TAB=""

            # Activate browser window if requested
            if [ "$activate" = "true" ]; then
                activate_response=$(api_request "POST" "/system/window/activate" "{\"browserId\":\"$name\"}")
                if echo "$activate_response" | grep -q '"activated"'; then
                    echo -e "${CYAN}Browser window activated${NC}"
                fi
            fi
        else
            show_error_details "$response"
        fi
    fi
}

cmd_create_browser() {
    local name=$1
    local config=$2

    if [ -z "$name" ]; then
        print_error "Usage: create <name> <config>"
        return 1
    fi
    
    local data="{\"name\":\"$name\""
    if [ -n "$config" ]; then
        data="${data},\"config\":$config"
    fi
    data="${data}}"
    
    response=$(api_request "POST" "/browsers" "$data")
    
    if echo "$response" | grep -q '"browserId"'; then
        print_success "Created browser: $name"
        CURRENT_BROWSER="$name"
        CURRENT_TAB=""
        echo -e "${CYAN}Switched to browser: $name${NC}"
    else
        show_error_details "$response"
    fi
}

cmd_list_browsers() {
    response=$(api_request "GET" "/browsers")
    
    if echo "$response" | grep -q '"browsers"'; then
        echo -e "${BOLD}Active Browsers:${NC}"
        
        # Parse JSON and display browsers
        echo "$response" | python3 -c "
import sys, json
try:
    data = json.load(sys.stdin)
    for browser in data.get('browsers', []):
        marker = '→' if browser['browserId'] == '$CURRENT_BROWSER' else ' '
        print(f\"  {marker} {browser['browserId']} - {browser.get('status', 'unknown')} - {browser.get('tabs', 0)} tabs\")
except:
    print('Error parsing response')
" 2>/dev/null || echo "$response"
    else
        show_error_details "$response"
    fi
}

cmd_use_browser() {
    local name=$1
    
    if [ -z "$name" ]; then
        print_error "Usage: use <browser-name>"
        return 1
    fi
    
    # Check if browser exists
    response=$(api_request "GET" "/browsers/$name")
    
    if echo "$response" | grep -q '"browserId"'; then
        CURRENT_BROWSER="$name"
        CURRENT_TAB=""
        print_success "Switched to browser: $name"
    else
        print_error "Browser '$name' not found"
    fi
}

cmd_close_browser() {
    local name=${1:-$CURRENT_BROWSER}

    if [ -z "$name" ]; then
        print_error "Usage: close <name>"
        return 1
    fi

    response=$(api_request "DELETE" "/browsers/$name")

    if echo "$response" | grep -q '"message"'; then
        print_success "Closed browser: $name"
        if [ "$name" = "$CURRENT_BROWSER" ]; then
            CURRENT_BROWSER=""
            CURRENT_TAB=""
        fi
    else
        show_error_details "$response"
    fi
}

# Tab Management Commands
cmd_list_tabs() {
    if [ -z "$CURRENT_BROWSER" ]; then
        print_error "No browser selected. Use 'use <name>'"
        return 1
    fi
    
    response=$(api_request "GET" "/browsers/$CURRENT_BROWSER/tabs")
    
    if echo "$response" | grep -q '"tabs"'; then
        echo -e "${BOLD}Tabs in $CURRENT_BROWSER:${NC}"
        
        # Parse and display tabs
        echo "$response" | python3 -c "
import sys, json
try:
    data = json.load(sys.stdin)
    for tab in data.get('tabs', []):
        active = '●' if tab.get('active') else '○'
        marker = '→' if tab['tabId'] == '$CURRENT_TAB' else ' '
        print(f\"  {marker} {active} {tab['tabId']} - {tab.get('title', 'Untitled')[:50]}\")
except:
    print('Error parsing response')
" 2>/dev/null || echo "$response"
    else
        show_error_details "$response"
    fi
}

cmd_tab() {
    local tab_id=$1
    local url=$2
    local activate=${3:-true}

    # If no tab_id provided, switch to active tab
    if [ -z "$tab_id" ]; then
        CURRENT_TAB=""
        print_info "Switched to active tab"
        return 0
    fi

    if [ -z "$CURRENT_BROWSER" ]; then
        print_error "No browser selected. Use 'browser <name>'"
        return 1
    fi

    # Check if tab exists by getting list of tabs
    response=$(api_request "GET" "/browsers/$CURRENT_BROWSER/tabs")

    local tab_exists=false
    if echo "$response" | grep -q '"tabs"'; then
        # Check if tab_id exists in the list
        if echo "$response" | grep -q "\"tabId\":\"$tab_id\""; then
            tab_exists=true
        fi
    fi

    if [ "$tab_exists" = true ]; then
        # Tab exists, switch to it
        CURRENT_TAB="$tab_id"

        # If activate is true, activate the tab in the browser UI
        if [ "$activate" = "true" ]; then
            local activate_data="{\"tabId\":\"$tab_id\",\"activate\":true}"
            activate_response=$(api_request "POST" "/browsers/$CURRENT_BROWSER/tabs/$tab_id/activate" "$activate_data")

            if echo "$activate_response" | grep -q '"success"'; then
                print_success "Switched to tab: $tab_id (activated)"
            else
                print_success "Switched to tab: $tab_id (activation may have failed)"
            fi
        else
            print_success "Switched to tab: $tab_id"
        fi
    else
        # Tab doesn't exist, create it
        print_info "Tab '$tab_id' not found, creating..."

        local data="{\"tabId\":\"$tab_id\""
        if [ -n "$url" ]; then
            data="${data},\"url\":\"$url\"}"
        else
            data="${data}}"
        fi

        response=$(browser_request "POST" "tabs" "$data")

        if echo "$response" | grep -q '"tabId"'; then
            created_tab_id=$(echo "$response" | grep -o '"tabId":"[^"]*' | cut -d'"' -f4)
            print_success "Created tab: $created_tab_id"
            CURRENT_TAB="$created_tab_id"
        else
            show_error_details "$response"
        fi
    fi
}

cmd_new_tab() {
    local tab_id=$1
    local url=$2

    local data="{}"
    if [ -n "$tab_id" ]; then
        data="{\"tabId\":\"$tab_id\""
        if [ -n "$url" ]; then
            data="${data},\"url\":\"$url\"}"
        else
            data="${data}}"
        fi
    elif [ -n "$url" ]; then
        data="{\"url\":\"$url\"}"
    fi

    response=$(browser_request "POST" "tabs" "$data")

    if echo "$response" | grep -q '"tabId"'; then
        tab_id=$(echo "$response" | grep -o '"tabId":"[^"]*' | cut -d'"' -f4)
        print_success "Created tab: $tab_id"
        CURRENT_TAB="$tab_id"
    else
        show_error_details "$response"
    fi
}

cmd_use_tab() {
    local tab_id=$1

    if [ -z "$tab_id" ]; then
        CURRENT_TAB=""
        print_info "Switched to active tab"
        return 0
    fi

    CURRENT_TAB="$tab_id"
    print_success "Switched to tab: $tab_id"
}

cmd_close_tab() {
    local tab_id=${1:-$CURRENT_TAB}

    if [ -z "$tab_id" ]; then
        print_error "Usage: closeTab <id> (use * to close all tabs)"
        return 1
    fi

    # Check if user wants to close all tabs
    if [ "$tab_id" = "*" ]; then
        response=$(browser_request "DELETE" "tabs" "{}")
        if echo "$response" | grep -q '"success"'; then
            print_success "Closed all tabs"
            CURRENT_TAB=""
        else
            show_error_details "$response"
        fi
    else
        # Close specific tab
        response=$(browser_request "DELETE" "tabs/$tab_id" "{}")
        if echo "$response" | grep -q '"success"'; then
            print_success "Closed tab: $tab_id"
            if [ "$tab_id" = "$CURRENT_TAB" ]; then
                CURRENT_TAB=""
            fi
        else
            show_error_details "$response"
        fi
    fi
}

# Navigation Commands
cmd_navigate() {
    local url=$1
    
    if [ -z "$url" ]; then
        print_error "Usage: nav <url>"
        return 1
    fi
    
    response=$(browser_request "POST" "navigate" "{\"url\":\"$url\"}")
    
    if echo "$response" | grep -q '"url"'; then
        print_success "Navigated to: $url"
    else
        show_error_details "$response"
    fi
}

cmd_scroll_down() {
    local pixels=${1:-500}
    
    response=$(browser_request "POST" "scroll/down" "{\"pixels\":$pixels}")
    
    if echo "$response" | grep -q '"scrollPosition"'; then
        print_success "Scrolled down $pixels pixels"
    else
        show_error_details "$response"
    fi
}

cmd_scroll_up() {
    local pixels=${1:-500}
    
    response=$(browser_request "POST" "scroll/up" "{\"pixels\":$pixels}")
    
    if echo "$response" | grep -q '"scrollPosition"'; then
        print_success "Scrolled up $pixels pixels"
    else
        show_error_details "$response"
    fi
}

# Interaction Commands
cmd_click() {
    local x=$1
    local y=$2
    
    if [ -z "$x" ] || [ -z "$y" ]; then
        print_error "Usage: click <x> <y>"
        return 1
    fi
    
    response=$(browser_request "POST" "click/viewport" "{\"x\":$x,\"y\":$y}")
    
    if echo "$response" | grep -q '"clicked"'; then
        print_success "Clicked at ($x, $y)"
    else
        show_error_details "$response"
    fi
}

cmd_type() {
    local text="$*"
    
    if [ -z "$text" ]; then
        print_error "Usage: type <text>"
        return 1
    fi
    
    # Escape quotes in text
    text=$(echo "$text" | sed 's/"/\\"/g')
    
    response=$(browser_request "POST" "type" "{\"text\":\"$text\"}")
    
    if echo "$response" | grep -q '"typed"'; then
        print_success "Typed text"
    else
        show_error_details "$response"
    fi
}

cmd_key() {
    local key=$1
    
    if [ -z "$key" ]; then
        print_error "Usage: key <key>"
        return 1
    fi
    
    response=$(browser_request "POST" "key" "{\"key\":\"$key\"}")
    
    if echo "$response" | grep -q '"key"'; then
        print_success "Pressed: $key"
    else
        show_error_details "$response"
    fi
}

# Content Extraction Commands
cmd_get_html() {
    local selector=$1
    
    local data="{}"
    if [ -n "$selector" ]; then
        data="{\"selector\":\"$selector\"}"
    fi
    
    response=$(browser_request "POST" "get/html" "$data")
    
    if echo "$response" | grep -q '"html"'; then
        html=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['html'])" 2>/dev/null)
        display_content_with_save_hint "$html" "page.html" "html"
    else
        show_error_details "$response"
    fi
}

cmd_get_markdown() {
    response=$(browser_request "POST" "get/markdown" "{}")
    
    if echo "$response" | grep -q '"markdown"'; then
        markdown=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['markdown'])" 2>/dev/null)
        display_content_with_save_hint "$markdown" "page.md" "markdown"
    else
        show_error_details "$response"
    fi
}

cmd_screenshot() {
    local filename=$1
    
    response=$(browser_request "POST" "screenshot" "{}")
    
    if echo "$response" | grep -q '"screenshot"'; then
        screenshot=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['screenshot'])" 2>/dev/null)
        
        if [ -n "$filename" ]; then
            # Save directly if filename provided
            echo "$screenshot" | base64 -d > "$filename" 2>/dev/null || echo "$screenshot" > "$filename"
            print_success "Screenshot saved to: $filename"
        else
            # Store for later saving
            LAST_CONTENT="$screenshot"
            LAST_SUGGESTED_FILENAME="screenshot.png"
            print_success "Screenshot captured (use 'save <filename>' to save)"
        fi
    else
        show_error_details "$response"
    fi
}

# System Commands
cmd_sys_click() {
    local x=$1
    local y=$2

    if [ -z "$x" ] || [ -z "$y" ]; then
        print_error "Usage: sysClick <x> <y>"
        return 1
    fi

    response=$(api_request "POST" "/system/mouse/click" "{\"x\":$x,\"y\":$y}")

    if echo "$response" | grep -q '"clicked"'; then
        print_success "System clicked at ($x, $y)"
    else
        show_error_details "$response"
    fi
}

cmd_sys_type() {
    local text="$*"

    if [ -z "$text" ]; then
        print_error "Usage: sysType <text>"
        return 1
    fi

    # Escape quotes in text
    text=$(echo "$text" | sed 's/"/\\"/g')

    response=$(api_request "POST" "/system/keyboard/type" "{\"text\":\"$text\"}")

    if echo "$response" | grep -q '"typed"'; then
        print_success "System typed text"
    else
        show_error_details "$response"
    fi
}

# Utility Commands
cmd_save() {
    local filename=$1
    
    if [ -z "$filename" ]; then
        filename="$LAST_SUGGESTED_FILENAME"
    fi
    
    if [ -z "$LAST_CONTENT" ]; then
        print_error "No content to save"
        return 1
    fi
    
    # Check if content is base64 encoded (for screenshots)
    if [[ "$LAST_CONTENT" == *"data:image"* ]]; then
        # Extract base64 data and decode
        echo "$LAST_CONTENT" | sed 's/data:image\/[^;]*;base64,//' | base64 -d > "$filename" 2>/dev/null
    else
        echo "$LAST_CONTENT" > "$filename"
    fi
    
    print_success "Saved to: $filename"
}

cmd_verbose() {
    if [ "$VERBOSE" = true ]; then
        VERBOSE=false
        print_info "Verbose mode: OFF"
    else
        VERBOSE=true
        print_info "Verbose mode: ON"
    fi
}

# Command completion setup
setup_completion() {
    # List of all commands
    BROWSER_COMMANDS=(
        "help" "h" "exit" "quit" "q" "clear" "status" "verbose" "save"
        "browser" "browsers" "ls" "close" "restart" "clearData"
        "tabs" "tab" "closeTab" "ct"
        "goto" "navigate" "open" "go" "back" "forward" "sd" "scrollDown" "su" "scrollUp" "search"
        "click" "clickEl" "clickLink" "clickOver" "type" "key"
        "html" "md" "markdown" "text" "links" "meta" "metadata" "ss" "screenshot" "overlay"
        "sysMove" "sysClick" "sysType" "sysKey" "sysScreen"
    )

    # Configure readline for better experience
    bind 'set completion-ignore-case on' 2>/dev/null
    bind 'set show-all-if-ambiguous on' 2>/dev/null

    # Tab completion function that works with read -e
    __complete_browser_command() {
        local current="$READLINE_LINE"
        local word="${current##* }"  # Get last word
        local matches=()

        # If current line is empty or only spaces, show all commands
        if [[ -z "${current// /}" ]]; then
            return 0
        fi

        # Find matching commands
        for cmd in "${BROWSER_COMMANDS[@]}"; do
            if [[ "$word" == "" ]] || [[ "$cmd" == "$word"* ]]; then
                matches+=("$cmd")
            fi
        done

        if [ ${#matches[@]} -eq 1 ]; then
            # Single match - replace the word
            local prefix="${current% *}"
            if [ "$prefix" = "$current" ]; then
                READLINE_LINE="${matches[0]} "
            else
                READLINE_LINE="$prefix ${matches[0]} "
            fi
            READLINE_POINT=${#READLINE_LINE}
        elif [ ${#matches[@]} -gt 1 ]; then
            # Multiple matches - show them
            echo
            echo -e "${DIM}Available commands:${NC}"
            printf '  %s\n' "${matches[@]}" | column 2>/dev/null || printf '  %s\n' "${matches[@]}"
            return 1
        fi
        return 0
    }

    # Bind tab to our completion function
    bind -x '"\t": __complete_browser_command' 2>/dev/null
}

# Main interactive loop
interactive_mode() {
    print_header
    echo -e "${DIM}Type 'help' for commands, 'exit' to quit${NC}"
    echo -e "${DIM}Tab for autocomplete, ↑/↓ for history${NC}"
    echo

    # Setup command completion
    setup_completion

    # Enable command history
    history -r "$HISTFILE" 2>/dev/null

    # Disable history expansion
    set +H 2>/dev/null

    while true; do
        # Build prompt
        if [ -n "$CURRENT_BROWSER" ]; then
            if [ -n "$CURRENT_TAB" ]; then
                prompt="${GREEN}[$CURRENT_BROWSER:$CURRENT_TAB]${NC} > "
            else
                prompt="${GREEN}[$CURRENT_BROWSER]${NC} > "
            fi
        else
            prompt="${CYAN}[no browser]${NC} > "
        fi

        # Read command with readline support (enables arrow keys for history)
        if ! IFS= read -r -e -p "$(echo -e "$prompt")" input; then
            echo
            break
        fi

        # Handle empty input
        if [ -z "$input" ]; then
            continue
        fi

        # Add to history
        history -s "$input" 2>/dev/null

        # Parse command and arguments
        cmd=$(echo "$input" | awk '{print $1}')
        args=$(echo "$input" | cut -d' ' -f2-)
        if [ "$args" = "$input" ]; then
            args=""
        fi
        
        # Process command
        case "$cmd" in
            # Browser Management
            browser)
                cmd_browser $args
                ;;
            browsers|ls)
                cmd_list_browsers
                ;;
            close)
                cmd_close_browser $args
                ;;
            restart)
                browser=${args:-$CURRENT_BROWSER}
                [ -n "$browser" ] && api_request "POST" "/browsers/$browser/restart" "{}"
                ;;
            clearData)
                browser=${args:-$CURRENT_BROWSER}
                [ -n "$browser" ] && api_request "POST" "/browsers/$browser/clear" "{\"cookies\":true,\"cache\":true}"
                ;;
            status)
                browser=${args:-$CURRENT_BROWSER}
                [ -n "$browser" ] && api_request "GET" "/browsers/$browser/status"
                ;;

            # Tab Management
            tabs)
                cmd_list_tabs
                ;;
            tab)
                cmd_tab $args
                ;;
            closeTab|ct)
                cmd_close_tab $args
                ;;

            # Navigation
            goto|navigate|open|go)
                cmd_navigate $args
                ;;
            back)
                browser_request "POST" "back" "{}"
                ;;
            forward)
                browser_request "POST" "forward" "{}"
                ;;
            sd|scrollDown)
                cmd_scroll_down $args
                ;;
            su|scrollUp)
                cmd_scroll_up $args
                ;;
            search)
                # Valid search engines
                valid_engines="google bing duckduckgo yahoo brave"

                # Get the last word from args
                last_word=$(echo "$args" | awk '{print $NF}')

                # Check if last word is a valid engine
                if echo "$valid_engines" | grep -qw "$last_word"; then
                    # Last word is an engine, everything before is the query
                    engine="$last_word"
                    query=$(echo "$args" | sed "s/ $last_word$//")
                else
                    # No valid engine specified, entire args is the query
                    query="$args"
                    engine="google"
                fi

                if [ -z "$query" ]; then
                    print_error "Usage: search <query> [engine]"
                else
                    response=$(browser_request "POST" "search" "{\"query\":\"$query\",\"engine\":\"$engine\"}")
                    if echo "$response" | grep -q '"success"'; then
                        print_success "Searched for: $query (using $engine)"
                    else
                        show_error_details "$response"
                    fi
                fi
                ;;

            # Interaction
            click)
                cmd_click $args
                ;;
            clickEl)
                selector="$args"
                browser_request "POST" "click/element" "{\"selector\":\"$selector\"}"
                ;;
            clickLink)
                text="$args"
                browser_request "POST" "click/link" "{\"text\":\"$text\"}"
                ;;
            clickOver)
                label="$args"
                browser_request "POST" "click/overlay" "{\"label\":\"$label\"}"
                ;;
            type)
                cmd_type $args
                ;;
            key)
                cmd_key $args
                ;;

            # Content Extraction
            html)
                cmd_get_html $args
                ;;
            md|markdown)
                cmd_get_markdown
                ;;
            text)
                response=$(browser_request "POST" "get/text" "{}")
                if echo "$response" | grep -q '"text"'; then
                    text=$(echo "$response" | python3 -c "import sys, json; print(json.load(sys.stdin)['text'])" 2>/dev/null)
                    display_content_with_save_hint "$text" "page.txt" "text"
                fi
                ;;
            links)
                response=$(browser_request "POST" "get/links" "{}")
                if echo "$response" | grep -q '"links"'; then
                    links=$(echo "$response" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for link in data['links']:
    print(f\"[{link.get('text', 'No text')}]({link.get('href', '#')})\")
" 2>/dev/null)
                    display_content_with_save_hint "$links" "links.md" "markdown"
                fi
                ;;
            meta|metadata)
                response=$(browser_request "POST" "get/metadata" "{}")
                echo "$response" | python3 -m json.tool 2>/dev/null || echo "$response"
                ;;
            ss|screenshot)
                cmd_screenshot $args
                ;;
            overlay)
                response=$(browser_request "POST" "overlay" "{}")
                echo "$response" | python3 -m json.tool 2>/dev/null || echo "$response"
                ;;
            
            # System Control
            sysMove)
                x=$(echo "$args" | cut -d' ' -f1)
                y=$(echo "$args" | cut -d' ' -f2)
                api_request "POST" "/system/mouse/move" "{\"x\":$x,\"y\":$y}"
                ;;
            sysClick)
                cmd_sys_click $args
                ;;
            sysType)
                cmd_sys_type $args
                ;;
            sysKey)
                key="$args"
                api_request "POST" "/system/keyboard/key" "{\"key\":\"$key\"}"
                ;;
            sysScreen)
                response=$(api_request "POST" "/system/screen" "{}")
                if echo "$response" | grep -q '"screenshot"'; then
                    # Extract the base64 screenshot data
                    screenshot_data=$(echo "$response" | grep -o '"screenshot":"[^"]*' | cut -d'"' -f4)

                    # Check if screenshot data is not empty (should start with data:image/png;base64,)
                    if echo "$screenshot_data" | grep -q "base64,.*[A-Za-z0-9]"; then
                        # Remove the data:image/png;base64, prefix to get just the base64 data
                        base64_data=$(echo "$screenshot_data" | sed 's/data:image\/png;base64,//')

                        # Create screenshots directory if it doesn't exist
                        mkdir -p screenshots

                        # Generate filename with timestamp
                        filename="screenshots/system_$(date +%Y%m%d_%H%M%S).png"

                        # Decode and save the screenshot
                        echo "$base64_data" | base64 -d > "$filename"

                        print_success "System screenshot saved to: $filename"
                        LAST_CONTENT="$filename"
                    else
                        print_error "Screenshot data is empty - the API may have encountered an error"
                        if [ "$VERBOSE" = true ]; then
                            echo "$response"
                        fi
                    fi
                else
                    show_error_details "$response"
                fi
                ;;

            # Utilities
            save)
                cmd_save $args
                ;;
            verbose)
                cmd_verbose
                ;;
            clear)
                clear
                print_header
                ;;
            help|h|?)
                cmd_help
                ;;
            exit|quit|q)
                print_info "Goodbye!"
                exit 0
                ;;
            *)
                print_error "Unknown command: $cmd (type 'help' for commands)"
                ;;
        esac
    done
}

# Non-interactive mode (single command execution)
non_interactive_mode() {
    local cmd=$1
    shift
    local args="$@"
    
    # Set flag for non-interactive mode
    NON_INTERACTIVE_MODE=true
    
    # Execute the command
    case "$cmd" in
        create|browsers|use|delete|nav|click|type|key|html|md|ss|help)
            # Execute command logic directly
            interactive_mode <<< "$cmd $args"
            ;;
        *)
            print_error "Unknown command: $cmd"
            exit 1
            ;;
    esac
}

# Handle Ctrl+C gracefully
trap 'echo -e "\n${YELLOW}Use exit or quit to exit properly${NC}"' INT

# Save history on exit
trap 'history -w "$HISTFILE" 2>/dev/null' EXIT

# Main entry point
main() {
    if [ $# -gt 0 ]; then
        # Non-interactive mode: execute single command
        non_interactive_mode "$@"
    else
        # Interactive mode
        interactive_mode
    fi
}

# Run main
main "$@"