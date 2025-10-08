#!/bin/bash

# Browser Management API Tests
# Tests creating, listing, and managing browser instances

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Test: Browser CRUD Operations
suite_start "Browser CRUD Operations"

    test_start "Create browser with name"
        response=$(api_call "POST" "/browsers" '{"name": "shopping", "config": {"headless": false, "viewport": {"width": 1920, "height": 1080}}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "shopping" && \
        assert_json_field_exists "$body" "userDataDir" && \
        assert_json_field "$body" "status" "running"; then
            test_pass
        else
            test_fail "Failed to create browser with name"
        fi

    test_start "Create second browser with different name"
        response=$(api_call "POST" "/browsers" '{"name": "banking", "config": {"headless": false}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "banking" && \
        assert_json_field "$body" "status" "running"; then
            test_pass
        else
            test_fail "Failed to create second browser"
        fi

    test_start "List all browsers"
        response=$(api_call "GET" "/browsers")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "browsers"; then
            browser_count=$(echo "$body" | jq '.browsers | length')
            if [ "$browser_count" -ge 2 ]; then
                test_pass "Found $browser_count browsers"
            else
                test_fail "Expected at least 2 browsers, found $browser_count"
            fi
        else
            test_fail "Failed to list browsers"
        fi

    test_start "Get browser details"
        response=$(api_call "GET" "/browsers/shopping")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "shopping" && \
        assert_json_field "$body" "status" "running" && \
        assert_json_field_exists "$body" "tabs" && \
        assert_json_field_exists "$body" "config"; then
            test_pass
        else
            test_fail "Failed to get browser details"
        fi

    test_start "Get non-existent browser returns 404"
        response=$(api_call "GET" "/browsers/nonexistent")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for non-existent browser, got $status"
        fi

    test_start "Create browser with duplicate name returns error"
        response=$(api_call "POST" "/browsers" '{"name": "shopping"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for duplicate browser name, got $status"
        fi

    test_start "Restart browser"
        response=$(api_call "POST" "/browsers/shopping/restart")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "shopping" && \
        assert_json_field "$body" "status" "running"; then
            test_pass
        else
            test_fail "Failed to restart browser"
        fi

    test_start "Clear browser data (deletes user data dir and restarts)"
        response=$(api_call "POST" "/browsers/shopping/clear")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "message" && \
        assert_json_field "$body" "userDataDeleted" "true" && \
        assert_json_field "$body" "browserId" "shopping" && \
        assert_json_field "$body" "status" "running"; then
            test_pass
        else
            test_fail "Failed to clear browser data (should delete user data and restart)"
        fi

    test_start "Get browser status"
        response=$(api_call "GET" "/browsers/shopping/status")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "shopping" && \
        assert_json_field "$body" "status" "running" && \
        assert_json_field "$body" "healthy" "true" && \
        assert_json_field_exists "$body" "tabs" && \
        assert_json_field_exists "$body" "memory"; then
            test_pass
        else
            test_fail "Failed to get browser status"
        fi

suite_end

# Test: Browser Configuration Options
suite_start "Browser Configuration Options"

    test_start "Create browser with custom user agent"
        response=$(api_call "POST" "/browsers" '{"name": "custom-ua", "config": {"userAgent": "CustomUserAgent/1.0"}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "custom-ua"; then
            test_pass
            # Clean up
            api_call "DELETE" "/browsers/custom-ua" > /dev/null 2>&1
        else
            test_fail "Failed to create browser with custom user agent"
        fi

    test_start "Create browser with proxy"
        response=$(api_call "POST" "/browsers" '{"name": "proxy-browser", "config": {"proxy": "http://proxy.example.com:8080"}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "proxy-browser"; then
            test_pass
            # Clean up
            api_call "DELETE" "/browsers/proxy-browser" > /dev/null 2>&1
        else
            test_fail "Failed to create browser with proxy"
        fi

    test_start "Create browser with extensions"
        response=$(api_call "POST" "/browsers" '{"name": "ext-browser", "config": {"extensions": ["adblock", "1password"]}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "ext-browser"; then
            test_pass
            # Clean up
            api_call "DELETE" "/browsers/ext-browser" > /dev/null 2>&1
        else
            test_fail "Failed to create browser with extensions"
        fi

    test_start "Create browser with custom viewport"
        response=$(api_call "POST" "/browsers" '{"name": "mobile", "config": {"viewport": {"width": 375, "height": 667}}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "mobile"; then
            test_pass
            # Clean up
            api_call "DELETE" "/browsers/mobile" > /dev/null 2>&1
        else
            test_fail "Failed to create browser with custom viewport"
        fi

suite_end

# Test: Browser Deletion
suite_start "Browser Deletion"

    test_start "Delete browser and keep user data"
        response=$(api_call "DELETE" "/browsers/banking" '{"keepUserData": true}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "message" && \
        assert_json_field "$body" "userDataDeleted" "false"; then
            test_pass
        else
            test_fail "Failed to delete browser keeping user data"
        fi

    test_start "Delete browser and remove user data"
        response=$(api_call "DELETE" "/browsers/shopping" '{"keepUserData": false}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "message" && \
        assert_json_field "$body" "userDataDeleted" "true"; then
            test_pass
        else
            test_fail "Failed to delete browser with user data"
        fi

    test_start "Delete non-existent browser returns 404"
        response=$(api_call "DELETE" "/browsers/nonexistent")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for deleting non-existent browser, got $status"
        fi

suite_end

# Test: Parallel Browser Operations
suite_start "Parallel Browser Operations"

    test_start "Create multiple browsers in parallel"
        # Start creation of multiple browsers in parallel
        response1=$(api_call "POST" "/browsers" '{"name": "parallel1"}' &)
        response2=$(api_call "POST" "/browsers" '{"name": "parallel2"}' &)
        response3=$(api_call "POST" "/browsers" '{"name": "parallel3"}' &)

        # Wait for all requests to complete
        wait

        # Check that all requests succeeded
        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && [ "$status3" = "200" ]; then
            test_pass "Created 3 browsers in parallel"
            
            # Clean up the parallel browsers
            api_call "DELETE" "/browsers/parallel1" > /dev/null 2>&1 &
            api_call "DELETE" "/browsers/parallel2" > /dev/null 2>&1 &
            api_call "DELETE" "/browsers/parallel3" > /dev/null 2>&1 &
            wait
        else
            test_fail "Failed to create browsers in parallel (status: $status1, $status2, $status3)"
        fi

suite_end

# Test: Global Status
suite_start "Global Status"

    test_start "Get global API status"
        response=$(api_call "GET" "/status")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "api" && \
        assert_json_field_exists "$body" "browsers" && \
        assert_json_field_exists "$body" "totalTabs" && \
        assert_json_field_exists "$body" "memory"; then
            test_pass
        else
            test_fail "Failed to get global status"
        fi

suite_end

# Show summary
test_summary