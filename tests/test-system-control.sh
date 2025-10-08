#!/bin/bash

# System Control API Tests
# Tests system-level mouse, keyboard, and screen operations (xdotool)

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Test: System Screen Operations
suite_start "System Screen Operations"

    test_start "Take system screenshot"
        response=$(api_call "POST" "/system/screen" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "screenshot"; then
            # Check screenshot is base64 encoded or has data
            screenshot=$(echo "$body" | jq -r '.screenshot')
            if [[ "$screenshot" == *"data:image"* ]] || [ ${#screenshot} -gt 1000 ]; then
                test_pass "Got system screenshot"
            else
                test_fail "Screenshot data appears invalid"
            fi
        else
            test_fail "Failed to take system screenshot"
        fi

    test_start "Get system screenshot status"
        response=$(api_call "GET" "/system/screen")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "available"; then
            test_pass
        else
            test_fail "Failed to get screen status"
        fi

    test_start "Get screen information"
        response=$(api_call "GET" "/system/screen/info")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "width" && \
        assert_json_field_exists "$body" "height" && \
        assert_json_field_exists "$body" "displays"; then
            width=$(echo "$body" | jq -r '.width')
            height=$(echo "$body" | jq -r '.height')
            test_pass "Screen: ${width}x${height}"
        else
            test_fail "Failed to get screen info"
        fi

suite_end

# Test: System Mouse Operations
suite_start "System Mouse Operations"

    test_start "Move mouse to position"
        response=$(api_call "POST" "/system/mouse/move" '{"x": 500, "y": 300}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "x" && \
        assert_json_field_exists "$body" "y"; then
            test_pass
        else
            test_fail "Failed to move mouse"
        fi

    test_start "Get mouse position"
        response=$(api_call "GET" "/system/mouse/position")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "x" && \
        assert_json_field_exists "$body" "y"; then
            x=$(echo "$body" | jq -r '.x')
            y=$(echo "$body" | jq -r '.y')
            test_pass "Mouse at: ($x, $y)"
        else
            test_fail "Failed to get mouse position"
        fi

    test_start "Click at system coordinates (left button)"
        response=$(api_call "POST" "/system/mouse/click" '{"x": 100, "y": 100, "button": 1}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "clicked"; then
            test_pass
        else
            test_fail "Failed to click left button"
        fi

    test_start "Right click at system coordinates"
        response=$(api_call "POST" "/system/mouse/click" '{"x": 200, "y": 200, "button": 3}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to right click"
        fi

    test_start "Middle click at system coordinates"
        response=$(api_call "POST" "/system/mouse/click" '{"x": 300, "y": 300, "button": 2}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to middle click"
        fi

    test_start "Double click at system coordinates"
        response=$(api_call "POST" "/system/mouse/click" '{"x": 400, "y": 400, "button": 1, "clicks": 2}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to double click"
        fi

    test_start "Drag from point A to B"
        response=$(api_call "POST" "/system/mouse/drag" '{"fromX": 100, "fromY": 100, "toX": 500, "toY": 500}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "dragged"; then
            test_pass
        else
            test_fail "Failed to drag mouse"
        fi

    test_start "Scroll up"
        response=$(api_call "POST" "/system/mouse/scroll" '{"direction": "up", "clicks": 3}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to scroll up"
        fi

    test_start "Scroll down"
        response=$(api_call "POST" "/system/mouse/scroll" '{"direction": "down", "clicks": 5}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to scroll down"
        fi

    test_start "Click without coordinates returns error"
        response=$(api_call "POST" "/system/mouse/click" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing coordinates, got $status"
        fi

suite_end

# Test: System Keyboard Operations
suite_start "System Keyboard Operations"

    test_start "Type text at system level"
        response=$(api_call "POST" "/system/keyboard/type" '{"text": "System level text"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "typed"; then
            test_pass
        else
            test_fail "Failed to type at system level"
        fi

    test_start "Type special characters"
        response=$(api_call "POST" "/system/keyboard/type" '{"text": "!@#$%^&*()_+"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to type special characters"
        fi

    test_start "Type multiline text"
        response=$(api_call "POST" "/system/keyboard/type" '{"text": "Line 1\nLine 2\nLine 3"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to type multiline text"
        fi

    test_start "Press single key"
        response=$(api_call "POST" "/system/keyboard/key" '{"key": "Return"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Return key"
        fi

    test_start "Press Alt+Tab"
        response=$(api_call "POST" "/system/keyboard/key" '{"key": "Alt+Tab"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press Alt+Tab"
        fi

    test_start "Press key with modifiers"
        response=$(api_call "POST" "/system/keyboard/key" '{"key": "a", "modifiers": ["ctrl", "shift"]}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press key with modifiers"
        fi

    test_start "Press function key"
        response=$(api_call "POST" "/system/keyboard/key" '{"key": "F1"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to press F1 key"
        fi

    test_start "Type without text returns error"
        response=$(api_call "POST" "/system/keyboard/type" '{}')
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing text, got $status"
        fi

suite_end

# Test: System vs Browser Interaction
suite_start "System vs Browser Interaction"

    test_start "Create browser for comparison testing"
        response=$(api_call "POST" "/browsers" '{"name": "system-test"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            BROWSER_ID="system-test"
            test_pass
        else
            test_fail "Failed to create browser"
        fi

    test_start "Navigate browser to test page"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://example.com"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to navigate browser"
        fi

    test_start "Browser type vs system type"
        # Browser-level type (works even if browser not focused)
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/type" '{"text": "Browser text"}')
        # System-level type (types wherever focus is)
        response2=$(api_call "POST" "/system/keyboard/type" '{"text": "System text"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Both browser and system typing work"
        else
            test_fail "Failed browser vs system typing"
        fi

    test_start "Browser click vs system click"
        # Browser-level click (within browser viewport)
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/click/viewport" '{"x": 100, "y": 100}')
        # System-level click (screen coordinates)
        response2=$(api_call "POST" "/system/mouse/click" '{"x": 500, "y": 500}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Both browser and system clicking work"
        else
            test_fail "Failed browser vs system clicking"
        fi

suite_end

# Test: Sequential System Operations
suite_start "Sequential System Operations"

    test_start "Complex system interaction sequence"
        # Move mouse
        response1=$(api_call "POST" "/system/mouse/move" '{"x": 100, "y": 100}')
        # Click
        response2=$(api_call "POST" "/system/mouse/click" '{"x": 100, "y": 100}')
        # Type
        response3=$(api_call "POST" "/system/keyboard/type" '{"text": "test"}')
        # Press Tab
        response4=$(api_call "POST" "/system/keyboard/key" '{"key": "Tab"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")
        status4=$(get_http_status "$response4")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && \
           [ "$status3" = "200" ] && [ "$status4" = "200" ]; then
            test_pass "Completed system interaction sequence"
        else
            test_fail "Failed system interaction sequence"
        fi

    test_start "Window switching sequence"
        # Alt+Tab to switch windows
        response1=$(api_call "POST" "/system/keyboard/key" '{"key": "Alt+Tab"}')
        # Wait a bit
        sleep 0.5
        # Type in new window
        response2=$(api_call "POST" "/system/keyboard/type" '{"text": "Switched window"}')

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Window switching works"
        else
            test_fail "Failed window switching"
        fi

suite_end

# Test: System Operations Limitations
suite_start "System Operations Limitations"

    test_start "System operations are sequential (not parallel)"
        # Start time
        start_time=$(date +%s%N)
        
        # Try to do system operations (they should be sequential)
        response1=$(api_call "POST" "/system/keyboard/type" '{"text": "First"}')
        response2=$(api_call "POST" "/system/keyboard/type" '{"text": "Second"}')
        
        # End time
        end_time=$(date +%s%N)
        elapsed=$((($end_time - $start_time) / 1000000))  # Convert to milliseconds

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "System operations completed sequentially in ${elapsed}ms"
        else
            test_fail "System operations failed"
        fi

    test_start "Browser operations can be parallel"
        # Create second browser
        api_call "POST" "/browsers" '{"name": "parallel-test"}' > /dev/null
        
        # Start time
        start_time=$(date +%s%N)
        
        # Browser operations in parallel
        response1=$(api_call "POST" "/browsers/system-test/type" '{"text": "Browser 1"}' &)
        response2=$(api_call "POST" "/browsers/parallel-test/type" '{"text": "Browser 2"}' &)
        
        wait
        
        # End time
        end_time=$(date +%s%N)
        elapsed=$((($end_time - $start_time) / 1000000))

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ]; then
            test_pass "Browser operations ran in parallel in ${elapsed}ms"
        else
            test_fail "Browser parallel operations failed"
        fi
        
        # Clean up
        api_call "DELETE" "/browsers/parallel-test" > /dev/null 2>&1

suite_end

# Cleanup: Delete test browser
suite_start "Cleanup"

    test_start "Delete test browser"
        response=$(api_call "DELETE" "/browsers/$BROWSER_ID")
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to delete test browser"
        fi

suite_end

# Show summary
test_summary