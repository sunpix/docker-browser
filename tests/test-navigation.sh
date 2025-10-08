#!/bin/bash

# Navigation API Tests
# Tests browser navigation, scrolling, and history operations

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Setup: Create test browsers
suite_start "Setup Test Browsers"

    test_start "Create test browser for navigation"
        response=$(api_call "POST" "/browsers" '{"name": "nav-test"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "nav-test"; then
            test_pass
            BROWSER_ID="nav-test"
        else
            test_fail "Failed to create test browser"
            exit 1
        fi

    test_start "Create tab for navigation tests"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "main", "url": "https://example.com"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            TAB_ID="main"
            test_pass
        else
            test_fail "Failed to create test tab"
        fi

suite_end

# Test: Basic Navigation
suite_start "Basic Navigation"

    test_start "Navigate to URL in active tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.org"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url" && \
        assert_json_field_exists "$body" "title"; then
            test_pass
        else
            test_fail "Failed to navigate to URL"
        fi

    test_start "Navigate to URL in specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" "{\"url\": \"https://github.com\", \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url" && \
        assert_json_field_exists "$body" "title"; then
            test_pass
        else
            test_fail "Failed to navigate in specific tab"
        fi

    test_start "Navigate with waitUntil option"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.com", "waitUntil": "networkidle2"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url"; then
            test_pass
        else
            test_fail "Failed to navigate with waitUntil option"
        fi

    test_start "Navigate without URL returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing URL, got $status"
        fi

    test_start "Navigate to invalid URL returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "not-a-valid-url"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for invalid URL, got $status"
        fi

suite_end

# Test: History Navigation
suite_start "History Navigation"

    test_start "Navigate to create history"
        api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.com"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.org"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.net"}' > /dev/null
        test_pass "Created navigation history"

    test_start "Go back in history"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/back" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url"; then
            current_url=$(echo "$body" | jq -r '.url')
            if [[ "$current_url" == *"example.org"* ]]; then
                test_pass "Went back to previous page"
            else
                test_fail "Expected to go back to example.org, got $current_url"
            fi
        else
            test_fail "Failed to go back in history"
        fi

    test_start "Go forward in history"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/forward" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url"; then
            current_url=$(echo "$body" | jq -r '.url')
            if [[ "$current_url" == *"example.net"* ]]; then
                test_pass "Went forward to next page"
            else
                test_fail "Expected to go forward to example.net, got $current_url"
            fi
        else
            test_fail "Failed to go forward in history"
        fi

    test_start "Go back without specifying tab (uses active)"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/back" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url"; then
            test_pass
        else
            test_fail "Failed to go back without specifying tab"
        fi

suite_end

# Test: Scrolling
suite_start "Scrolling"

    test_start "Scroll down with default pixels"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/scroll/down" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "scrollPosition"; then
            test_pass
        else
            test_fail "Failed to scroll down"
        fi

    test_start "Scroll down with custom pixels"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/scroll/down" "{\"pixels\": 1000, \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "scrollPosition"; then
            test_pass
        else
            test_fail "Failed to scroll down with custom pixels"
        fi

    test_start "Scroll up with default pixels"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/scroll/up" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "scrollPosition"; then
            test_pass
        else
            test_fail "Failed to scroll up"
        fi

    test_start "Scroll up with custom pixels"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/scroll/up" "{\"pixels\": 250, \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "scrollPosition"; then
            test_pass
        else
            test_fail "Failed to scroll up with custom pixels"
        fi

    test_start "Scroll without specifying tab (uses active)"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/scroll/down" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to scroll without specifying tab"
        fi

suite_end

# Test: Multi-Tab Navigation
suite_start "Multi-Tab Navigation"

    test_start "Create additional tabs for multi-tab testing"
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab2", "url": "https://google.com"}')
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab3", "url": "https://bing.com"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Created additional tabs"
        else
            test_fail "Failed to create additional tabs"
        fi

    test_start "Navigate different tabs independently"
        # Navigate tab2
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://stackoverflow.com", "tabId": "tab2"}')
        # Navigate tab3  
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://reddit.com", "tabId": "tab3"}')
        
        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Navigated tabs independently"
        else
            test_fail "Failed to navigate tabs independently"
        fi

    test_start "Verify each tab maintains own history"
        # Go back in tab2
        response=$(api_call "POST" "/browsers/$BROWSER_ID/back" '{"tabId": "tab2"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            url=$(echo "$body" | jq -r '.url')
            if [[ "$url" == *"google.com"* ]]; then
                test_pass "Each tab maintains independent history"
            else
                test_fail "Expected tab2 to go back to google.com"
            fi
        else
            test_fail "Failed to verify independent tab history"
        fi

suite_end

# Test: Parallel Navigation
suite_start "Parallel Navigation"

    test_start "Navigate multiple tabs in parallel"
        # Start navigation in parallel
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://github.com", "tabId": "main"}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://gitlab.com", "tabId": "tab2"}' &)
        response3=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://bitbucket.org", "tabId": "tab3"}' &)

        # Wait for all requests to complete
        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && [ "$status3" = "200" ]; then
            test_pass "Navigated 3 tabs in parallel"
        else
            test_fail "Failed parallel navigation (status: $status1, $status2, $status3)"
        fi

suite_end

# Test: Cross-Browser Navigation
suite_start "Cross-Browser Navigation"

    test_start "Create second browser for testing"
        response=$(api_call "POST" "/browsers" '{"name": "nav-test2"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            BROWSER2_ID="nav-test2"
            test_pass
        else
            test_fail "Failed to create second browser"
        fi

    test_start "Navigate browsers independently in parallel"
        # Navigate both browsers in parallel
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://youtube.com"}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER2_ID/navigate" '{"url": "https://vimeo.com"}' &)

        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Navigated different browsers in parallel"
        else
            test_fail "Failed to navigate browsers in parallel"
        fi

    test_start "Verify browser isolation during navigation"
        # Get current URL of first browser
        response=$(api_call "GET" "/browsers/$BROWSER_ID/tabs")
        body=$(get_response_body "$response")
        
        # Should still be on youtube.com, not affected by other browser
        first_tab_url=$(echo "$body" | jq -r '.tabs[0].url')
        
        if [[ "$first_tab_url" == *"youtube"* ]]; then
            test_pass "Browsers maintain independent navigation"
        else
            test_fail "Browser navigation was affected by other browser"
        fi

suite_end

# Test: Search Navigation
suite_start "Search Navigation"

    test_start "Search with default engine"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/search" '{"query": "puppeteer documentation"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url" && \
        assert_json_field_exists "$body" "engine"; then
            test_pass
        else
            test_fail "Failed to perform search"
        fi

    test_start "Search with specific engine"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/search" '{"query": "javascript tutorial", "engine": "duckduckgo"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "url" && \
        assert_json_field "$body" "engine" "duckduckgo"; then
            test_pass
        else
            test_fail "Failed to search with specific engine"
        fi

    test_start "Search in specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/search" "{\"query\": \"nodejs\", \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to search in specific tab"
        fi

    test_start "Get available search engines"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/search/engines")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "engines"; then
            engines=$(echo "$body" | jq -r '.engines[]' | wc -l)
            test_pass "Found $engines search engines"
        else
            test_fail "Failed to get search engines"
        fi

    test_start "Search without query returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/search" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing query, got $status"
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