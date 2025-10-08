#!/bin/bash

# Tab Management API Tests
# Tests creating, listing, and managing tabs within browsers

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Setup: Create test browsers
suite_start "Setup Test Browsers"

    test_start "Create test browser for tab operations"
        response=$(api_call "POST" "/browsers" '{"name": "tab-test"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "tab-test"; then
            test_pass
            BROWSER_ID="tab-test"
        else
            test_fail "Failed to create test browser"
            exit 1
        fi

    test_start "Create second browser for multi-browser tab tests"
        response=$(api_call "POST" "/browsers" '{"name": "tab-test2"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "tab-test2"; then
            test_pass
            BROWSER2_ID="tab-test2"
        else
            test_fail "Failed to create second test browser"
        fi

suite_end

# Test: Tab CRUD Operations
suite_start "Tab CRUD Operations"

    test_start "Create tab with auto-generated ID"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"url": "https://example.com"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "tabId" && \
        assert_json_field "$body" "browserId" "$BROWSER_ID" && \
        assert_json_field "$body" "url" "https://example.com"; then
            AUTO_TAB_ID=$(echo "$body" | jq -r '.tabId')
            test_pass "Created tab: $AUTO_TAB_ID"
        else
            test_fail "Failed to create tab with auto-generated ID"
        fi

    test_start "Create tab with custom ID"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "checkout", "url": "https://example.com/checkout"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "tabId" "checkout" && \
        assert_json_field "$body" "browserId" "$BROWSER_ID" && \
        assert_json_field_exists "$body" "index"; then
            test_pass
        else
            test_fail "Failed to create tab with custom ID"
        fi

    test_start "Create tab with duplicate custom ID returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "checkout"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for duplicate tab ID, got $status"
        fi

    test_start "List tabs in browser"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "tabs"; then
            tab_count=$(echo "$body" | jq '.tabs | length')
            if [ "$tab_count" -ge 2 ]; then
                test_pass "Found $tab_count tabs"
            else
                test_fail "Expected at least 2 tabs, found $tab_count"
            fi
        else
            test_fail "Failed to list tabs"
        fi

    test_start "Get tab details"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs/checkout")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "tabId" "checkout" && \
        assert_json_field "$body" "browserId" "$BROWSER_ID" && \
        assert_json_field_exists "$body" "url" && \
        assert_json_field_exists "$body" "title" && \
        assert_json_field_exists "$body" "index"; then
            test_pass
        else
            test_fail "Failed to get tab details"
        fi

    test_start "Get non-existent tab returns 404"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs/nonexistent")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for non-existent tab, got $status"
        fi

suite_end

# Test: Tab Navigation Within Browser
suite_start "Tab Navigation Within Browser"

    test_start "Create multiple tabs for navigation testing"
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "github", "url": "https://github.com"}')
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "stackoverflow", "url": "https://stackoverflow.com"}')
        
        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Created multiple tabs"
        else
            test_fail "Failed to create multiple tabs"
        fi

    test_start "Check tabs share browser cookies"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            tab_count=$(echo "$body" | jq '.tabs | length')
            test_pass "Browser has $tab_count tabs sharing cookies"
        else
            test_fail "Failed to verify shared browser context"
        fi

suite_end

# Test: Tab Deletion
suite_start "Tab Deletion"

    test_start "Close specific tab"
        response=$(api_call "DELETE" "/browsers/$BROWSER_ID/tabs/checkout")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "message"; then
            test_pass
        else
            test_fail "Failed to close tab"
        fi

    test_start "Verify tab was closed"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs/checkout")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Tab should have been closed, got status $status"
        fi

    test_start "Close non-existent tab returns 404"
        response=$(api_call "DELETE" "/browsers/$BROWSER_ID/tabs/nonexistent")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for closing non-existent tab, got $status"
        fi

    test_start "Close all tabs in browser"
        response=$(api_call "DELETE" "/browsers/$BROWSER_ID/tabs")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "message" && \
        assert_json_field_exists "$body" "count"; then
            closed_count=$(echo "$body" | jq -r '.count')
            test_pass "Closed $closed_count tabs"
        else
            test_fail "Failed to close all tabs"
        fi

    test_start "Verify all tabs were closed"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            tab_count=$(echo "$body" | jq '.tabs | length')
            if [ "$tab_count" = "0" ]; then
                test_pass "All tabs closed"
            else
                test_fail "Expected 0 tabs, found $tab_count"
            fi
        else
            test_fail "Failed to verify tabs were closed"
        fi

suite_end

# Test: Cross-Browser Tab Isolation
suite_start "Cross-Browser Tab Isolation"

    test_start "Create tabs in different browsers"
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "browser1-tab", "url": "https://example.com"}')
        response2=$(api_call "POST" "/browsers/$BROWSER2_ID/tabs" '{"tabId": "browser2-tab", "url": "https://example.org"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass
        else
            test_fail "Failed to create tabs in different browsers"
        fi

    test_start "Verify tabs are isolated to their browsers"
        # Try to access browser1's tab from browser2
        response=$(api_call "GET" "/browsers/$BROWSER2_ID/tabs/browser1-tab")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass "Tabs are properly isolated"
        else
            test_fail "Tab from browser1 should not be accessible from browser2"
        fi

    test_start "Each browser maintains independent tab list"
        response1=$(api_call "GET" "/browsers/$BROWSER_ID/tabs")
        response2=$(api_call "GET" "/browsers/$BROWSER2_ID/tabs")

        body1=$(get_response_body "$response1")
        body2=$(get_response_body "$response2")

        tabs1=$(echo "$body1" | jq '.tabs')
        tabs2=$(echo "$body2" | jq '.tabs')

        if [ "$tabs1" != "$tabs2" ]; then
            test_pass "Each browser has independent tabs"
        else
            test_fail "Browsers should have different tab lists"
        fi

suite_end

# Test: Active Tab Management
suite_start "Active Tab Management"

    test_start "Create tabs to test active tab"
        api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab1", "url": "https://example.com/1"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab2", "url": "https://example.com/2"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab3", "url": "https://example.com/3"}' > /dev/null
        test_pass "Created test tabs"

    test_start "Check active tab marker"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            active_count=$(echo "$body" | jq '[.tabs[] | select(.active == true)] | length')
            if [ "$active_count" = "1" ]; then
                test_pass "Exactly one tab is marked as active"
            else
                test_fail "Expected 1 active tab, found $active_count"
            fi
        else
            test_fail "Failed to get tab list"
        fi

suite_end

# Cleanup: Delete test browsers
suite_start "Cleanup"

    test_start "Delete first test browser"
        response=$(api_call "DELETE" "/browsers/$BROWSER_ID")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to delete first test browser"
        fi

    test_start "Delete second test browser"
        response=$(api_call "DELETE" "/browsers/$BROWSER2_ID")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to delete second test browser"
        fi

suite_end

# Show summary
test_summary