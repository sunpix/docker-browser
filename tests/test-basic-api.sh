#!/bin/bash

# Basic API functionality tests
# Tests core browser API endpoints using session-based approach

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Test: API Health and Basic Endpoints
suite_start "API Health & Basic Endpoints"

    test_start "API status endpoint responds"
        response=$(api_call "GET" "/status")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Status endpoint not responding correctly"
        fi

    test_start "Session list endpoint responds"
        response=$(api_call "GET" "/sessions")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "sessions" && \
        assert_json_field_exists "$body" "total"; then
            test_pass
        else
            test_fail "Session list endpoint not responding correctly"
        fi

suite_end

# Test: Navigation (Auto-creates session)
suite_start "Navigation with Session Auto-creation"

    test_start "Navigate to URL (creates session automatically)"
        response=$(api_call "POST" "/navigate" '{"url": "https://example.com"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "sessionId"; then
            
            SESSION_ID=$(echo "$body" | jq -r '.sessionId')
            test_pass "Session created: $SESSION_ID"
        else
            test_fail "Failed to navigate and create session"
        fi

    test_start "Navigate with existing session"
        response=$(api_call "POST" "/navigate" "{\"url\": \"https://nos.nl\", \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to navigate with existing session"
        fi

    test_start "Navigate without URL returns error"
        response=$(api_call "POST" "/navigate" "{}")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing URL, got $status"
        fi

suite_end

# Test: Page Interactions with Sessions
suite_start "Page Interactions with Sessions"

    test_start "Scroll down in session"
        response=$(api_call "POST" "/scroll/down" "{\"amount\": 100, \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to scroll down in session"
        fi

    test_start "Scroll up in session"
        response=$(api_call "POST" "/scroll/up" "{\"amount\": 50, \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to scroll up in session"
        fi

    test_start "Click on viewport coordinates in session"
        response=$(api_call "POST" "/click/viewport" "{\"x\": 100, \"y\": 100, \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to click on screen coordinates in session"
        fi

    test_start "Click element by selector in session"
        response=$(api_call "POST" "/click/element" "{\"selector\": \"a\", \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        # This might fail if no a element exists, but should not return 500
        if [ "$status" = "200" ] || [ "$status" = "404" ]; then
            test_pass
        else
            test_fail "Unexpected error clicking element (HTTP $status)"
        fi

    test_start "Click screen coordinates (system-level)"
        response=$(api_call "POST" "/click/screen" "{\"x\": 100, \"y\": 100}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to click screen coordinates"
        fi

    test_start "Type text with emulation in session"
        response=$(api_call "POST" "/click/type" "{\"text\": \"test\", \"emulate\": true, \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to type text with emulation"
        fi

    test_start "Press key combination in session"
        response=$(api_call "POST" "/click/key" "{\"keys\": \"Tab\", \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to press key combination"
        fi

suite_end

# Test: Content Extraction with Sessions
suite_start "Content Extraction with Sessions"

    test_start "Take screenshot in session"
        response=$(api_call "POST" "/screenshot" "{\"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "screenshot" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to take screenshot in session"
        fi

    test_start "Get page HTML in session"
        response=$(api_call "POST" "/get/html" "{\"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "html" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to get page HTML in session"
        fi

    test_start "Get page markdown in session"
        response=$(api_call "POST" "/get/markdown" "{\"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "markdown" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to get page markdown in session"
        fi

    test_start "Get page text in session"
        response=$(api_call "POST" "/get/text" "{\"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "text" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to get page text in session"
        fi

    test_start "Get page links in session"
        response=$(api_call "POST" "/get/links" "{\"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "links" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to get page links in session"
        fi

suite_end

# Test: Element Overlay with Sessions
suite_start "Element Overlay with Sessions"

    test_start "Show element overlay in session"
        response=$(api_call "POST" "/overlay" "{\"show\": true, \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to show element overlay in session"
        fi

    test_start "Hide element overlay in session"
        response=$(api_call "POST" "/overlay" "{\"show\": false, \"sessionId\": \"$SESSION_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to hide element overlay in session"
        fi

suite_end

# Test: Session Management
suite_start "Session Management"

    test_start "Get session info"
        response=$(api_call "GET" "/sessions/$SESSION_ID")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "$SESSION_ID"; then
            test_pass
        else
            test_fail "Failed to get session info"
        fi

    test_start "Get non-existent session returns error"
        response=$(api_call "GET" "/sessions/non-existent")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for non-existent session, got $status"
        fi

    test_start "Delete session"
        response=$(api_call "DELETE" "/sessions/$SESSION_ID")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to delete session"
        fi

    test_start "Delete non-existent session returns error"
        response=$(api_call "DELETE" "/sessions/non-existent")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for non-existent session deletion, got $status"
        fi

suite_end

# Test: Parallel Session Operations
suite_start "Parallel Session Operations"

    test_start "Create multiple sessions in parallel"
        # Start navigation to different URLs in parallel (each creates a new session)
        response1=$(api_call "POST" "/navigate" '{"url": "https://nos.nl"}' &)
        response2=$(api_call "POST" "/navigate" '{"url": "https://www.tweakers.net"}' &)
        response3=$(api_call "POST" "/navigate" '{"url": "https://example.com"}' &)

        # Wait for all requests to complete
        wait

        # Check that all requests succeeded and returned different session IDs
        session1=$(echo "$response1" | jq -r '.sessionId' 2>/dev/null)
        session2=$(echo "$response2" | jq -r '.sessionId' 2>/dev/null)
        session3=$(echo "$response3" | jq -r '.sessionId' 2>/dev/null)

        if [ -n "$session1" ] && [ -n "$session2" ] && [ -n "$session3" ] && \
        [ "$session1" != "$session2" ] && [ "$session2" != "$session3" ] && [ "$session1" != "$session3" ]; then
            test_pass "Created 3 different sessions: $session1, $session2, $session3"
            
            # Clean up the parallel sessions
            api_call "DELETE" "/sessions/$session1" >/dev/null 2>&1 &
            api_call "DELETE" "/sessions/$session2" >/dev/null 2>&1 &
            api_call "DELETE" "/sessions/$session3" >/dev/null 2>&1 &
            wait
        else
            test_fail "Failed to create multiple parallel sessions or sessions were not unique"
        fi

suite_end

# Show summary
test_summary