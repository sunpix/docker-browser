#!/bin/bash

# Simple Bash Test Framework
# Provides test functions with colored output and proper error handling

# Source .env if it exists
if [ -f "../.env" ]; then
    source ../.env
elif [ -f ".env" ]; then
    source .env
fi

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Test counters
TESTS_RUN=0
TESTS_PASSED=0
TESTS_FAILED=0

# Test state
CURRENT_TEST=""
TEST_ERRORS=()

# Helper functions
log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}✓${NC} $1"
}

log_error() {
    echo -e "${RED}✗${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

# Test framework functions
test_start() {
    local test_name="$1"
    CURRENT_TEST="$test_name"
    TESTS_RUN=$((TESTS_RUN + 1))
    echo -n "  Testing: $test_name ... "
}

test_pass() {
    echo -e "${GREEN}✓${NC}"
    TESTS_PASSED=$((TESTS_PASSED + 1))
}

test_fail() {
    local error_msg="$1"
    echo -e "${RED}✗${NC}"
    echo -e "    ${RED}Error:${NC} $error_msg"
    TEST_ERRORS+=("$CURRENT_TEST: $error_msg")
    TESTS_FAILED=$((TESTS_FAILED + 1))
}

# HTTP assertion functions
assert_http_status() {
    local expected_status="$1"
    local actual_status="$2"
    
    if [ "$actual_status" != "$expected_status" ]; then
        test_fail "Expected HTTP $expected_status, got $actual_status"
        return 1
    fi
    return 0
}

assert_json_field() {
    local json="$1"
    local field="$2"
    local expected="$3"
    
    local actual=$(echo "$json" | jq -r ".$field" 2>/dev/null)
    
    if [ "$actual" = "null" ] || [ "$actual" = "" ]; then
        test_fail "Field '$field' not found in JSON response"
        return 1
    fi
    
    if [ "$expected" != "" ] && [ "$actual" != "$expected" ]; then
        test_fail "Field '$field': expected '$expected', got '$actual'"
        return 1
    fi
    
    return 0
}

assert_json_field_exists() {
    local json="$1"
    local field="$2"
    
    local actual=$(echo "$json" | jq -r ".$field" 2>/dev/null)
    
    if [ "$actual" = "null" ]; then
        test_fail "Field '$field' not found in JSON response"
        return 1
    fi
    
    # Field exists even if empty string
    return 0
}

assert_not_empty() {
    local value="$1"
    local description="$2"
    
    if [ -z "$value" ] || [ "$value" = "null" ]; then
        test_fail "$description is empty or null"
        return 1
    fi
    
    return 0
}

# API call helper
api_call() {
    local method="$1"
    local endpoint="$2"
    local data="$3"
    local headers="$4"
    
    local url="${API_URL}${endpoint}"
    local curl_args="-s -w '\n%{http_code}' --max-time 30"
    
    if [ "$method" = "POST" ] || [ "$method" = "PUT" ] || [ "$method" = "PATCH" ]; then
        curl_args="$curl_args -X $method"
        if [ -n "$data" ]; then
            curl_args="$curl_args -H 'Content-Type: application/json' -d '$data'"
        fi
    elif [ "$method" = "DELETE" ]; then
        curl_args="$curl_args -X DELETE"
    fi
    
    if [ -n "$headers" ]; then
        curl_args="$curl_args $headers"
    fi
    
    # Execute curl and capture output
    eval "curl $curl_args '$url'"
}

# Extract HTTP status from api_call response
get_http_status() {
    local response="$1"
    echo "$response" | tail -n1
}

# Extract JSON body from api_call response  
get_response_body() {
    local response="$1"
    echo "$response" | head -n -1
}

# Test suite functions
suite_start() {
    local suite_name="$1"
    echo -e "\n${BLUE}=== $suite_name ===${NC}"
}

suite_end() {
    echo ""
}

# Test runner summary
test_summary() {
    echo -e "\n${BLUE}=== Test Summary ===${NC}"
    echo "Tests run: $TESTS_RUN"
    echo -e "Passed: ${GREEN}$TESTS_PASSED${NC}"
    
    if [ $TESTS_FAILED -gt 0 ]; then
        echo -e "Failed: ${RED}$TESTS_FAILED${NC}"
        echo -e "\n${RED}Failed tests:${NC}"
        for error in "${TEST_ERRORS[@]}"; do
            echo -e "  ${RED}•${NC} $error"
        done
        echo ""
        exit 1
    else
        echo -e "Failed: ${GREEN}0${NC}"
        echo -e "\n${GREEN}All tests passed!${NC}"
        exit 0
    fi
}

# Health check
check_api_health() {
    log_info "Checking API health..."
    
    local response=$(api_call "GET" "/status")
    local status=$(get_http_status "$response")
    
    if [ "$status" != "200" ]; then
        log_error "API is not responding (HTTP $status)"
        log_error "Make sure docker-compose is running: ./app.sh start"
        exit 1
    fi
    
    log_success "API is healthy and responding"
}

# Initialize test environment
test_init() {
    local api_url="$1"
    API_URL="${api_url:-http://localhost:9941}"
    
    echo -e "${GREEN}Browser API Test Suite${NC}"
    echo "API URL: $API_URL"
    
    # Check if jq is available
    if ! command -v jq &> /dev/null; then
        log_error "jq is required for JSON parsing. Please install jq."
        exit 1
    fi
    
    check_api_health
}

# Cleanup function for tests - session-based
cleanup_test_sessions() {
    # Clean up all sessions (sessions auto-cleanup but this forces immediate cleanup)
    api_call "DELETE" "/sessions" > /dev/null 2>&1
}

