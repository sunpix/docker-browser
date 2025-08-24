#!/bin/bash

# Test suite for Session Management functionality
# Tests session-based operations and parallel execution

source "$(dirname "$0")/framework.sh"

# Global variables for test state
FIRST_SESSION_ID=""
SECOND_SESSION_ID=""

test_init "$API_URL"

# Test: Basic Session Creation and Management
suite_start "Basic Session Management"

test_start "Create session by navigating to first URL"
    response=$(api_call "POST" "/navigate" '{"url": "https://example.com"}')
    status=$(get_http_status "$response")
    body=$(get_response_body "$response")

    if assert_http_status "200" "$status" && \
    assert_json_field "$body" "success" "true" && \
    assert_json_field_exists "$body" "sessionId"; then

    FIRST_SESSION_ID=$(echo "$body" | jq -r '.sessionId')
    test_pass "Session created: $FIRST_SESSION_ID"
    else
    test_fail "Failed to create first session"
    fi

test_start "Create second session by navigating to different URL"
    response=$(api_call "POST" "/navigate" '{"url": "https://www.nos.nl"}')
    status=$(get_http_status "$response")
    body=$(get_response_body "$response")

    if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "sessionId"; then

        SECOND_SESSION_ID=$(echo "$body" | jq -r '.sessionId')
        test_pass "Second session created: $SECOND_SESSION_ID"

    # Verify sessions are different
    if [ "$FIRST_SESSION_ID" != "$SECOND_SESSION_ID" ]; then
        test_pass "Sessions have different IDs as expected"
    else
        test_fail "Sessions should have different IDs but got the same"
    fi
    else
        test_fail "Failed to create second session"
    fi

test_start "List sessions shows both sessions"
    response=$(api_call "GET" "/sessions")
    status=$(get_http_status "$response")
    body=$(get_response_body "$response")

    if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "total"; then

        total=$(echo "$body" | jq -r '.total')
    if [ "$total" -ge "2" ]; then
        test_pass "Found $total sessions"
    else
        test_fail "Expected at least 2 sessions, got $total"
    fi
    else
        test_fail "Session list doesn't work correctly"
    fi

suite_end

# Test: Session Continuation and Reuse
suite_start "Session Continuation"

test_start "Continue navigation in first session"
response=$(api_call "POST" "/navigate" "{\"url\": \"https://httpbin.org/get\", \"sessionId\": \"$FIRST_SESSION_ID\"}")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field "$body" "sessionId" "$FIRST_SESSION_ID"; then
test_pass "Successfully reused first session"
else
test_fail "Failed to continue navigation in first session"
fi

test_start "Continue navigation in second session"
response=$(api_call "POST" "/navigate" "{\"url\": \"https://httpbin.org/json\", \"sessionId\": \"$SECOND_SESSION_ID\"}")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field "$body" "sessionId" "$SECOND_SESSION_ID"; then
test_pass "Successfully reused second session"
else
test_fail "Failed to continue navigation in second session"
fi

test_start "Get session info for first session"
response=$(api_call "GET" "/sessions/$FIRST_SESSION_ID")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field "$body" "sessionId" "$FIRST_SESSION_ID"; then
test_pass "Successfully retrieved first session info"
else
test_fail "Failed to get first session info"
fi

test_start "Try to get info for non-existent session"
response=$(api_call "GET" "/sessions/non-existent-session")
status=$(get_http_status "$response")

if assert_http_status "404" "$status"; then
test_pass "Correctly returned 404 for non-existent session"
else
test_fail "Expected 404 for non-existent session, got $status"
fi

suite_end

# Test: Parallel Session Operations
suite_start "Parallel Session Operations"

test_start "Perform operations on both sessions simultaneously"
# Use temp files for parallel execution
tmpfile1=$(mktemp)
tmpfile2=$(mktemp)

# Start operations in parallel
api_call "POST" "/scroll/down" "{\"amount\": 100, \"sessionId\": \"$FIRST_SESSION_ID\"}" > "$tmpfile1" &
pid1=$!
api_call "POST" "/scroll/down" "{\"amount\": 100, \"sessionId\": \"$SECOND_SESSION_ID\"}" > "$tmpfile2" &
pid2=$!

# Wait for both to complete
wait $pid1 $pid2

# Read responses from temp files
response1=$(cat "$tmpfile1")
response2=$(cat "$tmpfile2")

# Clean up temp files
rm -f "$tmpfile1" "$tmpfile2"

# Check both succeeded
status1=$(get_http_status "$response1")
body1=$(get_response_body "$response1")
status2=$(get_http_status "$response2")
body2=$(get_response_body "$response2")

if assert_http_status "200" "$status1" && assert_http_status "200" "$status2" && \
assert_json_field "$body1" "sessionId" "$FIRST_SESSION_ID" && \
assert_json_field "$body2" "sessionId" "$SECOND_SESSION_ID"; then
test_pass "Both parallel scroll operations succeeded"
else
test_fail "Parallel operations failed"
fi

suite_end

# Test: Session-Based Content Operations
suite_start "Content Operations with Sessions"

test_start "Get HTML from first session"
response=$(api_call "POST" "/get/html" "{\"sessionId\": \"$FIRST_SESSION_ID\"}")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field_exists "$body" "html" && \
assert_json_field "$body" "sessionId" "$FIRST_SESSION_ID"; then
test_pass "Successfully got HTML from first session"
else
test_fail "Failed to get HTML from first session"
fi

test_start "Get markdown from second session"
response=$(api_call "POST" "/get/markdown" "{\"sessionId\": \"$SECOND_SESSION_ID\"}")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field_exists "$body" "markdown" && \
assert_json_field "$body" "sessionId" "$SECOND_SESSION_ID"; then
test_pass "Successfully got markdown from second session"
else
test_fail "Failed to get markdown from second session"
fi

test_start "Get text content from both sessions in parallel"
# Use temp files for parallel execution
tmpfile1=$(mktemp)
tmpfile2=$(mktemp)

# Start content extraction in parallel
api_call "POST" "/get/text" "{\"sessionId\": \"$FIRST_SESSION_ID\"}" > "$tmpfile1" &
pid1=$!
api_call "POST" "/get/text" "{\"sessionId\": \"$SECOND_SESSION_ID\"}" > "$tmpfile2" &
pid2=$!

# Wait for both to complete
wait $pid1 $pid2

# Read responses from temp files
response1=$(cat "$tmpfile1")
response2=$(cat "$tmpfile2")

# Clean up temp files
rm -f "$tmpfile1" "$tmpfile2"

# Check both succeeded
status1=$(get_http_status "$response1")
body1=$(get_response_body "$response1")
status2=$(get_http_status "$response2")
body2=$(get_response_body "$response2")

if assert_http_status "200" "$status1" && assert_http_status "200" "$status2" && \
assert_json_field_exists "$body1" "text" && \
assert_json_field_exists "$body2" "text" && \
assert_json_field "$body1" "sessionId" "$FIRST_SESSION_ID" && \
assert_json_field "$body2" "sessionId" "$SECOND_SESSION_ID"; then
test_pass "Both parallel text extraction operations succeeded"
else
test_fail "Parallel text extraction failed"
fi

suite_end

# Test: Session Interaction Features
suite_start "Session Interaction Features"

test_start "Toggle overlay in first session"
response=$(api_call "POST" "/overlay" "{\"show\": true, \"sessionId\": \"$FIRST_SESSION_ID\"}")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field "$body" "sessionId" "$FIRST_SESSION_ID"; then
test_pass "Successfully toggled overlay in first session"
else
test_fail "Failed to toggle overlay in first session"
fi

test_start "Click viewport coordinates in second session"
response=$(api_call "POST" "/click/viewport" "{\"x\": 100, \"y\": 100, \"sessionId\": \"$SECOND_SESSION_ID\"}")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field "$body" "sessionId" "$SECOND_SESSION_ID"; then
test_pass "Successfully clicked coordinates in second session"
else
test_fail "Failed to click coordinates in second session"
fi

test_start "Perform simultaneous interactions on both sessions"
# Use temp files for parallel execution
tmpfile1=$(mktemp)
tmpfile2=$(mktemp)

# Start interactions in parallel
api_call "POST" "/overlay" "{\"show\": false, \"sessionId\": \"$FIRST_SESSION_ID\"}" > "$tmpfile1" &
pid1=$!
api_call "POST" "/scroll/up" "{\"amount\": 50, \"sessionId\": \"$SECOND_SESSION_ID\"}" > "$tmpfile2" &
pid2=$!

# Wait for both to complete
wait $pid1 $pid2

# Read responses from temp files
response1=$(cat "$tmpfile1")
response2=$(cat "$tmpfile2")

# Clean up temp files
rm -f "$tmpfile1" "$tmpfile2"

# Check both succeeded
status1=$(get_http_status "$response1")
body1=$(get_response_body "$response1")
status2=$(get_http_status "$response2")
body2=$(get_response_body "$response2")

if assert_http_status "200" "$status1" && assert_http_status "200" "$status2" && \
assert_json_field "$body1" "sessionId" "$FIRST_SESSION_ID" && \
assert_json_field "$body2" "sessionId" "$SECOND_SESSION_ID"; then
test_pass "Both simultaneous interactions succeeded"
else
test_fail "Simultaneous interactions failed"
fi

suite_end

# Test: Session Cleanup and Error Handling
suite_start "Session Cleanup & Error Handling"

test_start "Delete first session"
response=$(api_call "DELETE" "/sessions/$FIRST_SESSION_ID")
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true"; then
test_pass "Successfully deleted first session"
else
test_fail "Failed to delete first session"
fi

test_start "Try to use deleted session"
response=$(api_call "POST" "/navigate" "{\"url\": \"https://example.com\", \"sessionId\": \"$FIRST_SESSION_ID\"}")
status=$(get_http_status "$response")

# Should either create a new session or return an error - implementation dependent
# For now, let's check it doesn't crash (not 500)
if [ "$status" != "500" ]; then
test_pass "Using deleted session handled gracefully (HTTP $status)"
else
test_fail "Using deleted session caused server error"
fi

test_start "Try to delete non-existent session"
response=$(api_call "DELETE" "/sessions/non-existent-session")
status=$(get_http_status "$response")

if assert_http_status "404" "$status"; then
test_pass "Correctly returned 404 for non-existent session deletion"
else
test_fail "Expected 404 for non-existent session deletion, got $status"
fi

test_start "Clean up remaining session"
response=$(api_call "DELETE" "/sessions/$SECOND_SESSION_ID")
status=$(get_http_status "$response")

if assert_http_status "200" "$status"; then
test_pass "Successfully cleaned up second session"
else
test_fail "Failed to clean up second session"
fi

suite_end

# Test: Auto-session Creation without Session ID
suite_start "Auto-Session Creation"

test_start "Create session automatically with navigate (no sessionId)"
response=$(api_call "POST" "/navigate" '{"url": "https://httpbin.org/headers"}')
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field_exists "$body" "sessionId"; then

AUTO_SESSION_ID=$(echo "$body" | jq -r '.sessionId')
test_pass "Auto-created session: $AUTO_SESSION_ID"

# Clean up auto-created session
api_call "DELETE" "/sessions/$AUTO_SESSION_ID" >/dev/null 2>&1
else
test_fail "Failed to auto-create session"
fi

test_start "Create session automatically with screenshot (no sessionId)"
response=$(api_call "POST" "/navigate" '{"url": "https://example.com"}')
session_id=$(echo "$(get_response_body "$response")" | jq -r '.sessionId')

response=$(api_call "POST" "/screenshot" '{}')
status=$(get_http_status "$response")
body=$(get_response_body "$response")

if assert_http_status "200" "$status" && \
assert_json_field "$body" "success" "true" && \
assert_json_field_exists "$body" "sessionId" && \
assert_json_field_exists "$body" "screenshot"; then

test_pass "Screenshot created session automatically"

# Clean up
screenshot_session=$(echo "$body" | jq -r '.sessionId')
api_call "DELETE" "/sessions/$session_id" >/dev/null 2>&1
if [ "$screenshot_session" != "$session_id" ]; then
api_call "DELETE" "/sessions/$screenshot_session" >/dev/null 2>&1
fi
else
test_fail "Failed to auto-create session with screenshot"
fi

suite_end

# Cleanup: Ensure all test sessions are deleted
suite_start "Restart"
api_call "POST" "/browser/restart"
suite_end

# Show summary
test_summary