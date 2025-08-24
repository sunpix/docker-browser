#!/bin/bash

#  System Control tests
# Tests mouse and keyboard control via 

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Test: Mouse Control
suite_start "Mouse Control"

    test_start "Move mouse to specific position"
        response=$(api_call "POST" "/system/mouse/move" "{\"x\": 500, \"y\": 300}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to move mouse"
        fi

    test_start "Move mouse with negative coordinates"
        response=$(api_call "POST" "/system/mouse/move" "{\"x\": -100, \"y\": 300}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        # xdotool may accept negative coordinates so we just check for response
        if [ "$status" = "200" ] || [ "$status" = "500" ]; then
            test_pass
        else
            test_fail "Unexpected status for negative coordinates: $status"
        fi

    test_start "Move mouse without coordinates returns error"
        response=$(api_call "POST" "/system/mouse/move" "{}")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing coordinates, got $status"
        fi

    test_start "Click mouse at current position"
        response=$(api_call "POST" "/system/mouse/click" "{\"button\": 1}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to click mouse"
        fi

    test_start "Click mouse with right button"
        response=$(api_call "POST" "/system/mouse/click" "{\"button\": 3}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to right-click mouse"
        fi

    test_start "Click mouse with middle button"
        response=$(api_call "POST" "/system/mouse/click" "{\"button\": 2}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to middle-click mouse"
        fi

    test_start "Click mouse at specific coordinates"
        response=$(api_call "POST" "/system/mouse/click" "{\"x\": 400, \"y\": 200, \"button\": 1}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to click at coordinates"
        fi

    test_start "Double-click mouse"
        response=$(api_call "POST" "/system/mouse/click" "{\"button\": 1, \"clicks\": 2}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to double-click"
        fi

    test_start "Drag mouse from one position to another"
        response=$(api_call "POST" "/system/mouse/drag" "{\"fromX\": 100, \"fromY\": 100, \"toX\": 300, \"toY\": 300}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to drag mouse"
        fi

    test_start "Drag mouse without required coordinates returns error"
        response=$(api_call "POST" "/system/mouse/drag" "{\"fromX\": 100}")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing drag coordinates, got $status"
        fi

    test_start "Scroll mouse wheel down"
        response=$(api_call "POST" "/system/mouse/scroll" "{\"direction\": \"down\", \"amount\": 3}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to scroll down"
        fi

    test_start "Scroll mouse wheel up"
        response=$(api_call "POST" "/system/mouse/scroll" "{\"direction\": \"up\", \"amount\": 2}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to scroll up"
        fi

    test_start "Horizontal scroll right"
        response=$(api_call "POST" "/system/mouse/scroll" "{\"direction\": \"right\", \"amount\": 1}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to scroll right"
        fi

    test_start "Horizontal scroll left"
        response=$(api_call "POST" "/system/mouse/scroll" "{\"direction\": \"left\", \"amount\": 1}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to scroll left"
        fi

    test_start "Get current mouse position"
        response=$(api_call "GET" "/system/mouse/position")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "position"; then
            # Check nested fields
            position=$(echo "$body" | jq -r '.position')
            x=$(echo "$position" | jq -r '.x')
            y=$(echo "$position" | jq -r '.y')
            if [ "$x" != "null" ] && [ "$y" != "null" ]; then
                test_pass
            else
                test_fail "Position missing x or y coordinates"
            fi
        else
            test_fail "Failed to get mouse position"
        fi

suite_end

# Test: Keyboard Control
suite_start " Keyboard Control"

    test_start "Type text"
        response=$(api_call "POST" "/system/keyboard/type" "{\"text\": \"Hello World\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to type text"
        fi

    test_start "Type text with delay between characters"
        response=$(api_call "POST" "/system/keyboard/type" "{\"text\": \"Test\", \"delay\": 100}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to type with delay"
        fi

    test_start "Type without text returns error"
        response=$(api_call "POST" "/system/keyboard/type" "{}")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing text, got $status"
        fi

    test_start "Press single key"
        response=$(api_call "POST" "/system/keyboard/key" "{\"keys\": \"Return\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to press Enter key"
        fi

    test_start "Press key with modifier (Ctrl+A)"
        response=$(api_call "POST" "/system/keyboard/key" "{\"keys\": \"ctrl+a\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to press Ctrl+A"
        fi

    test_start "Press key with multiple modifiers (Ctrl+Shift+Tab)"
        response=$(api_call "POST" "/system/keyboard/key" "{\"keys\": \"ctrl+shift+Tab\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to press Ctrl+Shift+Tab"
        fi

    test_start "Press function key"
        response=$(api_call "POST" "/system/keyboard/key" "{\"keys\": \"F5\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to press F5 key"
        fi

    test_start "Press arrow key"
        response=$(api_call "POST" "/system/keyboard/key" "{\"keys\": \"Down\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true"; then
            test_pass
        else
            test_fail "Failed to press Down arrow"
        fi

    test_start "Press key without keys parameter returns error"
        response=$(api_call "POST" "/system/keyboard/key" "{}")
        status=$(get_http_status "$response")

        if assert_http_status "400" "$status"; then
            test_pass
        else
            test_fail "Expected 400 for missing keys, got $status"
        fi

suite_end

# Test: Screen Information
suite_start " Screen Information"

    test_start "Get screen information"
        response=$(api_call "GET" "/system/screen/info")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "success" "true" && \
        assert_json_field_exists "$body" "screen"; then
            
            # Verify screen dimensions are positive numbers
            width=$(echo "$body" | jq -r '.screen.width')
            height=$(echo "$body" | jq -r '.screen.height')
            
            if [ "$width" -gt 0 ] && [ "$height" -gt 0 ]; then
                test_pass
            else
                test_fail "Invalid screen dimensions: ${width}x${height}"
            fi
        else
            test_fail "Failed to get screen information"
        fi

suite_end

# Show summary
test_summary