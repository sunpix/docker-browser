#!/bin/bash

# Error handling tests
# Tests API error responses and malformed request handling

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Test: Error Response Format Consistency
suite_start "Error Response Format"

    test_start "Malformed JSON should return proper error"
        response=$(curl -s -w "\n%{http_code}" -X POST -H "Content-Type: application/json" -d '[invalid-json' "$API_URL/click/element")
        status=$(echo "$response" | tail -n1)
        body=$(echo "$response" | head -n -1)

        if assert_http_status "400" "$status"; then
            # Check if response is JSON, not HTML
            if echo "$body" | jq . >/dev/null 2>&1; then
                error_field=$(echo "$body" | jq -r '.error // empty')
                if [ -n "$error_field" ]; then
                    test_pass
                else
                    test_fail "Response is JSON but missing 'error' field: $body"
                fi
            else
                test_fail "Expected JSON error response, got HTML: $body"
            fi
        else
            test_fail "Expected 400 status for malformed JSON, got $status"
        fi

    test_start "Missing Content-Type should return proper error"
        response=$(curl -s -w "\n%{http_code}" -X POST -d '{"selector": "h1"}' "$API_URL/click/element")
        status=$(echo "$response" | tail -n1)
        body=$(echo "$response" | head -n -1)

        if assert_http_status "400" "$status"; then
            if echo "$body" | jq . >/dev/null 2>&1; then
                test_pass
            else
                test_fail "Expected JSON error response, got HTML: $body"
            fi
        else
            test_fail "Expected 400 status for missing Content-Type, got $status"
        fi

    test_start "Invalid selector should return proper error"
        response=$(api_call "POST" "/click/element" "{\"selector\": \"invalid>>selector\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "500" "$status"; then
            if echo "$body" | jq . >/dev/null 2>&1; then
                error_field=$(echo "$body" | jq -r '.error // empty')
                if [ -n "$error_field" ]; then
                    test_pass
                else
                    test_fail "Response is JSON but missing 'error' field: $body"
                fi
            else
                test_fail "Expected JSON error response, got HTML or other format: $body"
            fi
        else
            test_fail "Expected 500 status for invalid selector, got $status"
        fi

suite_end

# Test: Missing Required Fields
suite_start "Missing Required Fields"

    test_start "clickElement without selector returns 400"
        response=$(api_call "POST" "/click/element" "{}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "400" "$status" && \
        assert_json_field "$body" "error" && \
        echo "$body" | jq -r '.error' | grep -i "selector"; then
            test_pass
        else
            test_fail "Expected 400 with selector error message, got $status: $body"
        fi

    test_start "clickViewport without coordinates returns 400"
        response=$(api_call "POST" "/click/viewport" "{}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "400" "$status" && \
        assert_json_field "$body" "error" && \
        (echo "$body" | jq -r '.error' | grep -i "coordinate" || echo "$body" | jq -r '.error' | grep -i "required"); then
            test_pass
        else
            test_fail "Expected 400 with coordinates error message, got $status: $body"
        fi

    test_start "type without text returns 400"
        response=$(api_call "POST" "/click/type" "{}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "400" "$status" && \
        assert_json_field "$body" "error" && \
        (echo "$body" | jq -r '.error' | grep -i "text" || echo "$body" | jq -r '.error' | grep -i "required"); then
            test_pass
        else
            test_fail "Expected 400 with text required error message, got $status: $body"
        fi

    test_start "key without keys returns 400"
        response=$(api_call "POST" "/click/key" "{}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "400" "$status" && \
        assert_json_field "$body" "error" && \
        (echo "$body" | jq -r '.error' | grep -i "key" || echo "$body" | jq -r '.error' | grep -i "required"); then
            test_pass
        else
            test_fail "Expected 400 with keys required error message, got $status: $body"
        fi

    test_start "navigate without URL returns 400"
        response=$(api_call "POST" "/navigate" "{}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "400" "$status" && \
        assert_json_field "$body" "error" && \
        echo "$body" | jq -r '.error' | grep -i "url"; then
            test_pass
        else
            test_fail "Expected 400 with URL error message, got $status: $body"
        fi

suite_end

# Test: Session Management Errors  
suite_start "Session Management Errors"

    test_start "Operations on non-existent session create new session automatically"
        response=$(api_call "POST" "/navigate" "{\"url\": \"https://example.com\", \"sessionId\": \"test-auto-create-session\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        # Session-based API should create new session with the specified ID
        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field "$body" "sessionId" "test-auto-create-session"; then
            test_pass
            # Clean up the created session
            api_call "DELETE" "/sessions/test-auto-create-session" >/dev/null 2>&1
        else
            test_fail "Expected 200 with session creation, got $status: $body"
        fi

    test_start "Delete non-existent session returns 404"
        response=$(api_call "DELETE" "/sessions/truly-non-existent-session-id")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "404" "$status" && \
        assert_json_field "$body" "error"; then
            test_pass
        else
            test_fail "Expected 404 with error message, got $status: $body"
        fi

suite_end

# Cleanup any remaining test sessions
cleanup_test_sessions

# Show summary
test_summary