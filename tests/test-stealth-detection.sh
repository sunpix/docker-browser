#!/bin/bash

# Stealth Detection Tests
# Tests browser stealth capabilities against bot detection services

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Setup: Create test browser with VNC enabled
suite_start "Setup Stealth Test Browser"

    test_start "Create stealth test browser"
        response=$(api_call "POST" "/browsers" '{"name": "stealth-test", "config": {"enableVnc": true}}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
           assert_json_field "$body" "browserId" "stealth-test"; then
            test_pass
            BROWSER_ID="stealth-test"
        else
            test_fail "Failed to create stealth test browser"
            exit 1
        fi

suite_end

# Test: Bot Detection Sites
suite_start "Bot Detection Tests"

    test_start "Visit deviceandbrowserinfo.com bot detection"
        log_info "Navigating to bot detection page..."
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://deviceandbrowserinfo.com/are_you_a_bot"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
            log_success "Successfully loaded bot detection page"
        else
            test_fail "Failed to navigate to bot detection page"
        fi

    test_start "Wait for page to load and run detection"
        log_info "Waiting 8 seconds for bot detection to complete..."
        sleep 8
        test_pass

    test_start "Extract page content for analysis"
        response=$(api_call "GET" "/browsers/$BROWSER_ID/get/html")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            # Extract HTML content
            html=$(echo "$body" | jq -r '.html' 2>/dev/null || echo "$body")

            # Save HTML for manual inspection
            echo "$html" > /tmp/stealth-test-result.html

            # Check for common bot detection indicators
            if echo "$html" | grep -qi "you are a bot\|bot detected\|automation detected"; then
                test_fail "Bot detection FAILED - Browser was detected as a bot!"
                log_error "Check /tmp/stealth-test-result.html for details"
            elif echo "$html" | grep -qi "you are not a bot\|human detected\|not detected as bot"; then
                test_pass
                log_success "Bot detection PASSED - Browser appears human!"
            else
                test_pass
                log_warn "Could not determine bot detection result - manual review recommended"
                log_info "HTML saved to /tmp/stealth-test-result.html"
            fi
        else
            test_fail "Failed to extract page content"
        fi

    test_start "Take screenshot of bot detection result"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/screenshot" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            # Extract and save screenshot
            screenshot=$(echo "$body" | jq -r '.screenshot' 2>/dev/null)
            if [ ! -z "$screenshot" ] && [ "$screenshot" != "null" ]; then
                echo "$screenshot" | base64 -d > /tmp/stealth-test-screenshot.png 2>/dev/null
                test_pass
                log_success "Screenshot saved to /tmp/stealth-test-screenshot.png"
            else
                test_pass
                log_warn "Screenshot data not available"
            fi
        else
            test_fail "Failed to capture screenshot"
        fi

    test_start "Check navigator.webdriver property"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs/create" '{"tabId": "check-tab"}')

        # Navigate to a data URL that checks webdriver
        check_script='data:text/html,<script>document.body.innerHTML="webdriver: "+navigator.webdriver+"<br>hardwareConcurrency: "+navigator.hardwareConcurrency+"<br>deviceMemory: "+navigator.deviceMemory+"<br>languages: "+navigator.languages+"<br>platform: "+navigator.platform;</script>'

        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" "{\"url\": \"$check_script\", \"tabId\": \"check-tab\"}")
        status=$(get_http_status "$response")

        sleep 2

        response=$(api_call "GET" "/browsers/$BROWSER_ID/get/text?tabId=check-tab")
        text=$(echo "$response" | jq -r '.text' 2>/dev/null | grep -v "^$")

        log_info "Navigator properties: $text"

        if echo "$text" | grep -q "webdriver: false"; then
            test_pass
            log_success "navigator.webdriver is correctly set to false"
        else
            test_fail "navigator.webdriver check failed"
        fi

suite_end

# Additional Stealth Tests
suite_start "Additional Stealth Checks"

    test_start "Visit sannysoft bot detection"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://bot.sannysoft.com"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
            log_info "Waiting 5 seconds for detection tests..."
            sleep 5
        else
            test_fail "Failed to navigate to sannysoft bot detection"
        fi

    test_start "Capture sannysoft results"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/screenshot" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status"; then
            screenshot=$(echo "$body" | jq -r '.screenshot' 2>/dev/null)
            if [ ! -z "$screenshot" ] && [ "$screenshot" != "null" ]; then
                echo "$screenshot" | base64 -d > /tmp/sannysoft-test-screenshot.png 2>/dev/null
                test_pass
                log_success "Sannysoft screenshot saved to /tmp/sannysoft-test-screenshot.png"
            else
                test_pass
            fi
        else
            test_fail "Failed to capture sannysoft screenshot"
        fi

suite_end

# Cleanup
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

# Print summary
test_summary

log_info ""
log_info "==================== RESULTS ===================="
log_info "HTML Output: /tmp/stealth-test-result.html"
log_info "Bot Detection Screenshot: /tmp/stealth-test-screenshot.png"
log_info "Sannysoft Screenshot: /tmp/sannysoft-test-screenshot.png"
log_info ""
log_info "To view screenshots, copy them from the container:"
log_info "  docker cp <container>:/tmp/stealth-test-screenshot.png ."
log_info "  docker cp <container>:/tmp/sannysoft-test-screenshot.png ."
log_info "================================================="

exit $TESTS_FAILED
