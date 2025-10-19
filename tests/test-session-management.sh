#!/bin/bash

# Session Management API Tests
# Tests creating, listing, managing session profiles, and integrating with browser creation

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Cleanup function to ensure clean state
cleanup_sessions() {
    # Delete test sessions if they exist (ignore errors)
    api_call "DELETE" "/sessions/test-session-1?force=true" > /dev/null 2>&1
    api_call "DELETE" "/sessions/test-session-2?force=true" > /dev/null 2>&1
    api_call "DELETE" "/sessions/test-session-forked?force=true" > /dev/null 2>&1
    api_call "DELETE" "/sessions/test-session-renamed?force=true" > /dev/null 2>&1
    api_call "DELETE" "/sessions/default-session?force=true" > /dev/null 2>&1

    # Delete test browsers if they exist
    api_call "DELETE" "/browsers/test-browser-session" > /dev/null 2>&1
    api_call "DELETE" "/browsers/test-browser-fork" > /dev/null 2>&1
}

# Initial cleanup
cleanup_sessions

# Test: Session CRUD Operations
suite_start "Session CRUD Operations"

    test_start "List sessions (initially empty or with existing sessions)"
        response=$(api_call "GET" "/sessions")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field_exists "$body" "sessions"; then
            test_pass
        else
            test_fail "Failed to list sessions"
        fi

    test_start "Create new session"
        response=$(api_call "POST" "/sessions" '{"name": "test-session-1"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "session.name" "test-session-1" && \
           assert_json_field_exists "$body" "session.path"; then
            test_pass
        else
            test_fail "Failed to create session"
        fi

    test_start "Create duplicate session returns error"
        response=$(api_call "POST" "/sessions" '{"name": "test-session-1"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for duplicate session name, got $status"
        fi

    test_start "Create session with invalid name returns error"
        response=$(api_call "POST" "/sessions" '{"name": "../invalid-session"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for invalid session name, got $status"
        fi

    test_start "Get session details"
        response=$(api_call "GET" "/sessions/test-session-1")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "session.name" "test-session-1" && \
           assert_json_field_exists "$body" "session.size" && \
           assert_json_field "$body" "session.isDefault" "false" && \
           assert_json_field "$body" "session.inUse" "false"; then
            test_pass
        else
            test_fail "Failed to get session details"
        fi

    test_start "Get non-existent session returns 404"
        response=$(api_call "GET" "/sessions/nonexistent-session")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Expected 404 for non-existent session, got $status"
        fi

suite_end

# Test: Session Forking
suite_start "Session Forking"

    test_start "Fork session from existing session"
        response=$(api_call "POST" "/sessions" '{"name": "test-session-forked", "forkFrom": "test-session-1"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "session.name" "test-session-forked" && \
           assert_json_field "$body" "session.forkedFrom" "test-session-1"; then
            test_pass
        else
            test_fail "Failed to fork session"
        fi

    test_start "Fork from non-existent session returns error"
        response=$(api_call "POST" "/sessions" '{"name": "test-fork-fail", "forkFrom": "nonexistent-session"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for forking from non-existent session, got $status"
        fi

suite_end

# Test: Default Session Management
suite_start "Default Session Management"

    test_start "Set session as default"
        response=$(api_call "PUT" "/sessions/test-session-1/set-default")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "default" "test-session-1"; then
            test_pass
        else
            test_fail "Failed to set default session"
        fi

    test_start "Verify default session in list"
        response=$(api_call "GET" "/sessions")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "default" "test-session-1"; then
            test_pass
        else
            test_fail "Default session not reflected in list"
        fi

    test_start "Set non-existent session as default returns error"
        response=$(api_call "PUT" "/sessions/nonexistent-session/set-default")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for setting non-existent session as default, got $status"
        fi

suite_end

# Test: Session Renaming
suite_start "Session Renaming"

    test_start "Create session to rename"
        response=$(api_call "POST" "/sessions" '{"name": "test-session-2"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to create session for renaming test"
        fi

    test_start "Rename session"
        response=$(api_call "PUT" "/sessions/test-session-2/rename" '{"newName": "test-session-renamed"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "oldName" "test-session-2" && \
           assert_json_field "$body" "newName" "test-session-renamed"; then
            test_pass
        else
            test_fail "Failed to rename session"
        fi

    test_start "Verify renamed session exists"
        response=$(api_call "GET" "/sessions/test-session-renamed")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Renamed session not found"
        fi

    test_start "Verify old session name no longer exists"
        response=$(api_call "GET" "/sessions/test-session-2")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Old session name still exists after rename"
        fi

    test_start "Rename to existing session name returns error"
        response=$(api_call "PUT" "/sessions/test-session-renamed/rename" '{"newName": "test-session-1"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for renaming to existing session name, got $status"
        fi

suite_end

# Test: Browser Integration with Sessions
suite_start "Browser Integration with Sessions"

    test_start "Create browser using specific session"
        response=$(api_call "POST" "/browsers" '{"name": "test-browser-session", "config": {"sessionName": "test-session-1", "enableVnc": false}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "browserId" "test-browser-session"; then
            test_pass
        else
            test_fail "Failed to create browser with session"
        fi

    test_start "Verify session is marked as in use"
        response=$(api_call "GET" "/sessions/test-session-1")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "session.inUse" "true"; then
            # Check if usedBy array contains the browser
            used_by=$(echo "$body" | jq -r '.session.usedBy[]' 2>/dev/null)
            if echo "$used_by" | grep -q "test-browser-session"; then
                test_pass
            else
                test_fail "Session not marked as used by browser"
            fi
        else
            test_fail "Failed to verify session in-use status"
        fi

    test_start "Create browser by forking session"
        response=$(api_call "POST" "/browsers" '{"name": "test-browser-fork", "config": {"forkFrom": "test-session-forked", "enableVnc": false}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "browserId" "test-browser-fork"; then
            test_pass
        else
            test_fail "Failed to create browser by forking session"
        fi

    test_start "Cannot rename session while in use"
        response=$(api_call "PUT" "/sessions/test-session-1/rename" '{"newName": "test-session-in-use"}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for renaming session in use, got $status"
        fi

    test_start "Cannot delete session while in use without force"
        response=$(api_call "DELETE" "/sessions/test-session-1")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for deleting session in use without force, got $status"
        fi

    test_start "Close browser to release session"
        response=$(api_call "DELETE" "/browsers/test-browser-session")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to close browser"
        fi

    test_start "Verify session is no longer in use"
        response=$(api_call "GET" "/sessions/test-session-1")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "session.inUse" "false"; then
            test_pass
        else
            test_fail "Session still marked as in use after browser closed"
        fi

suite_end

# Test: Session Deletion
suite_start "Session Deletion"

    test_start "Delete session"
        response=$(api_call "DELETE" "/sessions/test-session-renamed")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to delete session"
        fi

    test_start "Verify deleted session no longer exists"
        response=$(api_call "GET" "/sessions/test-session-renamed")
        status=$(get_http_status "$response")

        if assert_http_status "404" "$status"; then
            test_pass
        else
            test_fail "Deleted session still accessible"
        fi

    test_start "Delete default session clears default"
        response=$(api_call "DELETE" "/sessions/test-session-1")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "wasDefault" "true"; then
            test_pass
        else
            test_fail "Failed to delete default session"
        fi

    test_start "Verify default session cleared in list"
        response=$(api_call "GET" "/sessions")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        # Default should be null or empty
        default_session=$(echo "$body" | jq -r '.default // empty')
        if [ -z "$default_session" ] || [ "$default_session" = "null" ]; then
            test_pass
        else
            test_fail "Default session not cleared: $default_session"
        fi

suite_end

# Final cleanup
cleanup_sessions

# Cleanup test browser
api_call "DELETE" "/browsers/test-browser-fork" > /dev/null 2>&1

test_summary
