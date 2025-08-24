#!/bin/bash

# Browser control tests
# Tests browser restart functionality

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Test: Browser Control
suite_start "Browser Control"

    test_start "Browser restart endpoint"
        response=$(api_call "POST" "/browser/restart")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
            # Give browser time to restart
            sleep 2
        else
            test_fail "Failed to restart browser"
        fi

    test_start "Verify browser is responsive after restart"
        response=$(api_call "GET" "/status")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Browser not responsive after restart"
        fi

suite_end

# Show summary
test_summary