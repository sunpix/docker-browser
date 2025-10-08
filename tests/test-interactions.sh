#!/bin/bash

# Interaction API Tests
# Tests clicking, typing, and keyboard interactions

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Setup: Create test browsers
suite_start "Setup Test Browsers"

    test_start "Create test browser for interactions"
        response=$(api_call "POST" "/browsers" '{"name": "interact-test"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "interact-test"; then
            test_pass
            BROWSER_ID="interact-test"
        else
            test_fail "Failed to create test browser"
            exit 1
        fi

    test_start "Navigate to test page"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.com"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to navigate to test page"
        fi

    test_start "Create specific tab for testing"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "interact-tab", "url": "https://www.google.com"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            TAB_ID="interact-tab"
            test_pass
        else
            test_fail "Failed to create test tab"
        fi

suite_end

# Test: Browser-Level Click Operations
suite_start "Browser-Level Click Operations"

    test_start "Click at viewport coordinates"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/viewport" '{"x": 100, "y": 200}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "clicked"; then
            test_pass
        else
            test_fail "Failed to click at viewport coordinates"
        fi

    test_start "Click at viewport coordinates in specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/viewport" "{\"x\": 150, \"y\": 250, \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "clicked"; then
            test_pass
        else
            test_fail "Failed to click in specific tab"
        fi

    test_start "Click element by selector"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/element" '{"selector": "a"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        # May fail if no link exists, but should not return 500
        if [ "$status" = "200" ] || [ "$status" = "404" ]; then
            test_pass
        else
            test_fail "Unexpected error clicking element (HTTP $status)"
        fi

    test_start "Click element in specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/element" "{\"selector\": \"input[type='text']\", \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")

        if [ "$status" = "200" ] || [ "$status" = "404" ]; then
            test_pass
        else
            test_fail "Unexpected error clicking element in tab (HTTP $status)"
        fi

    test_start "Click link by text"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/link" '{"text": "More information"}')
        status=$(get_http_status "$response")

        # May fail if link doesn't exist, but should not return 500
        if [ "$status" = "200" ] || [ "$status" = "404" ]; then
            test_pass
        else
            test_fail "Unexpected error clicking link (HTTP $status)"
        fi

    test_start "Click overlay element"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/overlay" '{"label": "A5"}')
        status=$(get_http_status "$response")

        # May fail if overlay doesn't exist
        if [ "$status" = "200" ] || [ "$status" = "404" ]; then
            test_pass
        else
            test_fail "Unexpected error clicking overlay (HTTP $status)"
        fi

    test_start "Click without required parameters returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/click/viewport" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing coordinates, got $status"
        fi

suite_end

# Test: Browser-Level Typing
suite_start "Browser-Level Typing"

    test_start "Type text in active element"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "Hello World"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "typed"; then
            test_pass
        else
            test_fail "Failed to type text"
        fi

    test_start "Type text in specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/type" "{\"text\": \"Test input\", \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "typed"; then
            test_pass
        else
            test_fail "Failed to type in specific tab"
        fi

    test_start "Type special characters"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "Special: !@#$%^&*()"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to type special characters"
        fi

    test_start "Type multiline text"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "Line 1\nLine 2\nLine 3"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to type multiline text"
        fi

    test_start "Type without text returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing text, got $status"
        fi

suite_end

# Test: Browser-Level Keyboard
suite_start "Browser-Level Keyboard"

    test_start "Press single key"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Enter"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "key"; then
            test_pass
        else
            test_fail "Failed to press Enter key"
        fi

    test_start "Press Escape key"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Escape"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Escape key"
        fi

    test_start "Press Tab key"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Tab"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Tab key"
        fi

    test_start "Press key combination with Ctrl"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Ctrl+A"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Ctrl+A"
        fi

    test_start "Press key combination with Cmd (Mac)"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Cmd+C"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Cmd+C"
        fi

    test_start "Press Shift+Tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Shift+Tab"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Shift+Tab"
        fi

    test_start "Press key in specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" "{\"key\": \"Enter\", \"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press key in specific tab"
        fi

    test_start "Press key without key parameter returns error"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing key, got $status"
        fi

suite_end

# Test: Complex Interaction Sequences
suite_start "Complex Interaction Sequences"

    test_start "Click and type sequence"
        # First click on an input field
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/click/element" "{\"selector\": \"input[type='text']\", \"tabId\": \"$TAB_ID\"}")
        # Then type text
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/type" "{\"text\": \"Search query\", \"tabId\": \"$TAB_ID\"}")
        # Then press Enter
        response3=$(api_call "POST" "/browsers/$BROWSER_ID/key" "{\"key\": \"Enter\", \"tabId\": \"$TAB_ID\"}")

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")

        # All should succeed or return expected errors
        if ([ "$status1" = "200" ] || [ "$status1" = "404" ]) && \
           [ "$status2" = "200" ] && \
           [ "$status3" = "200" ]; then
            test_pass "Completed interaction sequence"
        else
            test_fail "Failed interaction sequence (status: $status1, $status2, $status3)"
        fi

    test_start "Select all and delete"
        # Ctrl+A to select all
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Ctrl+A"}')
        # Delete key to clear
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Delete"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass
        else
            test_fail "Failed to select all and delete"
        fi

    test_start "Tab navigation sequence"
        # Press Tab multiple times
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Tab"}')
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Tab"}')
        response3=$(api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Tab"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && [ "$status3" = "200" ]; then
            test_pass "Completed tab navigation"
        else
            test_fail "Failed tab navigation"
        fi

suite_end

# Test: Parallel Interactions
suite_start "Parallel Interactions Across Browsers"

    test_start "Create second browser for parallel testing"
        response=$(api_call "POST" "/browsers" '{"name": "interact-test2"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            BROWSER2_ID="interact-test2"
            test_pass
        else
            test_fail "Failed to create second browser"
        fi

    test_start "Type in multiple browsers simultaneously"
        # Type in both browsers in parallel
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "Browser 1 text"}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER2_ID/type" '{"text": "Browser 2 text"}' &)

        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Typed in both browsers simultaneously"
        else
            test_fail "Failed parallel typing"
        fi

    test_start "Click in multiple browsers simultaneously"
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/click/viewport" '{"x": 100, "y": 100}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER2_ID/click/viewport" '{"x": 200, "y": 200}' &)

        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Clicked in both browsers simultaneously"
        else
            test_fail "Failed parallel clicking"
        fi

suite_end

# Test: Overlay Interactions
suite_start "Overlay Interactions"

    test_start "Get overlay screenshot"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/overlay" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "screenshot" && \
        assert_json_field_exists "$body" "elements"; then
            element_count=$(echo "$body" | jq '.elements | length')
            test_pass "Found $element_count clickable elements"
        else
            test_fail "Failed to get overlay"
        fi

    test_start "Click overlay label from screenshot"
        # First get overlay to see available labels
        response=$(api_call "POST" "/browsers/$BROWSER_ID/overlay" '{}')
        body=$(get_response_body "$response")
        
        # Extract first label if available
        first_label=$(echo "$body" | jq -r '.elements[0].label // empty' 2>/dev/null)
        
        if [ -n "$first_label" ]; then
            # Try to click the first label
            response=$(api_call "POST" "/browsers/$BROWSER_ID/click/overlay" "{\"label\": \"$first_label\"}")
            status=$(get_http_status "$response")
            
            if assert_http_status "200" "$status"; then
                test_pass "Clicked overlay label: $first_label"
            else
                test_fail "Failed to click overlay label"
            fi
        else
            test_pass "No overlay labels available to click"
        fi

suite_end

# Test: Form Interaction
suite_start "Form Interaction"

    test_start "Navigate to form page"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://www.w3schools.com/html/html_forms.asp"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to navigate to form page"
        fi

    test_start "Fill form field sequence"
        # Click first name field
        api_call "POST" "/browsers/$BROWSER_ID/click/element" '{"selector": "input[name=\"fname\"]"}' > /dev/null 2>&1
        # Type first name
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "John"}')
        
        # Tab to next field
        api_call "POST" "/browsers/$BROWSER_ID/key" '{"key": "Tab"}' > /dev/null 2>&1
        # Type last name  
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "Doe"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Filled form fields"
        else
            test_fail "Failed to fill form fields"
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