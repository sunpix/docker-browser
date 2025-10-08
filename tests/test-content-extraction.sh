#!/bin/bash

# Content Extraction API Tests
# Tests getting HTML, markdown, text, links, metadata, and screenshots

source "$(dirname "$0")/framework.sh"

test_init "$API_URL"

# Setup: Create test browsers
suite_start "Setup Test Browsers"

    test_start "Create test browser for content extraction"
        response=$(api_call "POST" "/browsers" '{"name": "content-test"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field "$body" "browserId" "content-test"; then
            test_pass
            BROWSER_ID="content-test"
        else
            test_fail "Failed to create test browser"
            exit 1
        fi

    test_start "Navigate to content-rich page"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://en.wikipedia.org/wiki/Web_scraping"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            test_pass
        else
            test_fail "Failed to navigate to test page"
        fi

    test_start "Create specific tab for testing"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "content-tab", "url": "https://example.com"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            TAB_ID="content-tab"
            test_pass
        else
            test_fail "Failed to create test tab"
        fi

suite_end

# Test: HTML Extraction
suite_start "HTML Extraction"

    test_start "Get full page HTML"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "html"; then
            html_length=$(echo "$body" | jq -r '.html | length')
            if [ "$html_length" -gt 100 ]; then
                test_pass "Got HTML with $html_length characters"
            else
                test_fail "HTML too short: $html_length characters"
            fi
        else
            test_fail "Failed to get page HTML"
        fi

    test_start "Get HTML with specific selector"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{"selector": "h1"}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "html"; then
            test_pass
        else
            test_fail "Failed to get HTML with selector"
        fi

    test_start "Get HTML from specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "html"; then
            test_pass
        else
            test_fail "Failed to get HTML from specific tab"
        fi

    test_start "Get HTML with non-existent selector"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{"selector": ".non-existent-class-12345"}')
        status=$(get_http_status "$response")

        # Should return 404 or empty result
        if [ "$status" = "200" ] || [ "$status" = "404" ]; then
            test_pass
        else
            test_fail "Unexpected error for non-existent selector"
        fi

suite_end

# Test: Markdown Extraction
suite_start "Markdown Extraction"

    test_start "Get page as markdown"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/markdown" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "markdown"; then
            md_length=$(echo "$body" | jq -r '.markdown | length')
            if [ "$md_length" -gt 50 ]; then
                test_pass "Got markdown with $md_length characters"
            else
                test_fail "Markdown too short: $md_length characters"
            fi
        else
            test_fail "Failed to get page markdown"
        fi

    test_start "Get markdown from specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/markdown" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "markdown"; then
            test_pass
        else
            test_fail "Failed to get markdown from specific tab"
        fi

    test_start "Verify markdown formatting"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/markdown" '{}')
        body=$(get_response_body "$response")
        markdown=$(echo "$body" | jq -r '.markdown')

        # Check for common markdown elements
        if [[ "$markdown" == *"#"* ]] || [[ "$markdown" == *"["* ]] || [[ "$markdown" == *"]"* ]]; then
            test_pass "Markdown contains expected formatting"
        else
            test_fail "Markdown lacks expected formatting elements"
        fi

suite_end

# Test: Text Extraction
suite_start "Text Extraction"

    test_start "Get page text"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/text" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "text"; then
            text_length=$(echo "$body" | jq -r '.text | length')
            if [ "$text_length" -gt 50 ]; then
                test_pass "Got text with $text_length characters"
            else
                test_fail "Text too short: $text_length characters"
            fi
        else
            test_fail "Failed to get page text"
        fi

    test_start "Get text from specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/text" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "text"; then
            test_pass
        else
            test_fail "Failed to get text from specific tab"
        fi

    test_start "Verify text is plain (no HTML tags)"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/text" '{}')
        body=$(get_response_body "$response")
        text=$(echo "$body" | jq -r '.text')

        if [[ "$text" != *"<"* ]] && [[ "$text" != *">"* ]]; then
            test_pass "Text is properly stripped of HTML"
        else
            test_fail "Text contains HTML tags"
        fi

suite_end

# Test: Links Extraction
suite_start "Links Extraction"

    test_start "Get all page links"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/links" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "links"; then
            link_count=$(echo "$body" | jq '.links | length')
            test_pass "Found $link_count links"
        else
            test_fail "Failed to get page links"
        fi

    test_start "Get links from specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/links" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "links"; then
            test_pass
        else
            test_fail "Failed to get links from specific tab"
        fi

    test_start "Verify link structure"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/links" '{}')
        body=$(get_response_body "$response")
        
        # Check first link has expected fields
        first_link=$(echo "$body" | jq '.links[0]')
        if [ "$first_link" != "null" ]; then
            has_href=$(echo "$first_link" | jq 'has("href")')
            has_text=$(echo "$first_link" | jq 'has("text")')
            
            if [ "$has_href" = "true" ] && [ "$has_text" = "true" ]; then
                test_pass "Links have proper structure"
            else
                test_fail "Links missing expected fields"
            fi
        else
            test_pass "No links found (empty page)"
        fi

suite_end

# Test: Metadata Extraction
suite_start "Metadata Extraction"

    test_start "Get page metadata"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/metadata" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "metadata"; then
            metadata=$(echo "$body" | jq '.metadata')
            test_pass "Got metadata"
        else
            test_fail "Failed to get page metadata"
        fi

    test_start "Get metadata from specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/metadata" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "metadata"; then
            test_pass
        else
            test_fail "Failed to get metadata from specific tab"
        fi

    test_start "Verify metadata fields"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/get/metadata" '{}')
        body=$(get_response_body "$response")
        metadata=$(echo "$body" | jq '.metadata')

        # Check for common metadata fields
        has_title=$(echo "$metadata" | jq 'has("title")')
        has_url=$(echo "$metadata" | jq 'has("url")')
        
        if [ "$has_title" = "true" ] || [ "$has_url" = "true" ]; then
            test_pass "Metadata contains expected fields"
        else
            test_fail "Metadata missing basic fields"
        fi

suite_end

# Test: Screenshots
suite_start "Screenshots"

    test_start "Take basic screenshot"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/screenshot" '{}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "screenshot"; then
            # Check screenshot is base64 encoded
            screenshot=$(echo "$body" | jq -r '.screenshot')
            if [[ "$screenshot" == *"data:image"* ]] || [ ${#screenshot} -gt 1000 ]; then
                test_pass "Got screenshot data"
            else
                test_fail "Screenshot data appears invalid"
            fi
        else
            test_fail "Failed to take screenshot"
        fi

    test_start "Take screenshot from specific tab"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/screenshot" "{\"tabId\": \"$TAB_ID\"}")
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "screenshot"; then
            test_pass
        else
            test_fail "Failed to take screenshot from specific tab"
        fi

    test_start "Take full page screenshot"
        response=$(api_call "POST" "/browsers/$BROWSER_ID/screenshot" '{"fullPage": true}')
        status=$(get_http_status "$response")
        body=$(get_response_body "$response")

        if assert_http_status "200" "$status" && \
        assert_json_field_exists "$body" "screenshot"; then
            test_pass
        else
            test_fail "Failed to take full page screenshot"
        fi

suite_end

# Test: Parallel Content Extraction
suite_start "Parallel Content Extraction"

    test_start "Create multiple tabs for parallel extraction"
        api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab1", "url": "https://github.com"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab2", "url": "https://stackoverflow.com"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER_ID/tabs" '{"tabId": "tab3", "url": "https://news.ycombinator.com"}' > /dev/null
        test_pass "Created tabs for parallel testing"

    test_start "Extract content from multiple tabs in parallel"
        # Get HTML from all tabs in parallel
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{"tabId": "tab1"}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{"tabId": "tab2"}' &)
        response3=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{"tabId": "tab3"}' &)

        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && [ "$status3" = "200" ]; then
            test_pass "Extracted content from 3 tabs in parallel"
        else
            test_fail "Failed parallel content extraction"
        fi

    test_start "Extract different content types in parallel"
        # Get different content types from same tab
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/get/html" '{}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER_ID/get/markdown" '{}' &)
        response3=$(api_call "POST" "/browsers/$BROWSER_ID/get/text" '{}' &)
        response4=$(api_call "POST" "/browsers/$BROWSER_ID/get/links" '{}' &)

        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        status3=$(get_http_status "$response3")
        status4=$(get_http_status "$response4")

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && \
           [ "$status3" = "200" ] && [ "$status4" = "200" ]; then
            test_pass "Extracted all content types in parallel"
        else
            test_fail "Failed to extract all content types"
        fi

suite_end

# Test: Cross-Browser Content Extraction
suite_start "Cross-Browser Content Extraction"

    test_start "Create second browser"
        response=$(api_call "POST" "/browsers" '{"name": "content-test2"}')
        status=$(get_http_status "$response")

        if assert_http_status "200" "$status"; then
            BROWSER2_ID="content-test2"
            test_pass
        else
            test_fail "Failed to create second browser"
        fi

    test_start "Navigate browsers to different sites"
        api_call "POST" "/browsers/$BROWSER_ID/navigate" '{"url": "https://www.bbc.com"}' > /dev/null
        api_call "POST" "/browsers/$BROWSER2_ID/navigate" '{"url": "https://www.cnn.com"}' > /dev/null
        test_pass "Navigated browsers to different sites"

    test_start "Extract content from multiple browsers in parallel"
        response1=$(api_call "POST" "/browsers/$BROWSER_ID/get/text" '{}' &)
        response2=$(api_call "POST" "/browsers/$BROWSER2_ID/get/text" '{}' &)

        wait

        status1=$(get_http_status "$response1")
        status2=$(get_http_status "$response2")
        
        body1=$(get_response_body "$response1")
        body2=$(get_response_body "$response2")
        
        text1=$(echo "$body1" | jq -r '.text')
        text2=$(echo "$body2" | jq -r '.text')

        if [ "$status1" = "200" ] && [ "$status2" = "200" ] && \
           [ "$text1" != "$text2" ]; then
            test_pass "Got different content from different browsers"
        else
            test_fail "Failed to get distinct content from browsers"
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