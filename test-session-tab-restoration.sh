#!/bin/bash

# Test script to verify tab restoration when using sessions
# This script tests the fix for the issue where tabs get lost when a browser
# is deleted and then recreated with the same session

API_URL="${API_URL:-http://localhost:9941}"

echo "=========================================="
echo "Session Tab Restoration Test"
echo "=========================================="
echo ""

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Step 1: Create a test session
echo -e "${YELLOW}Step 1: Creating test session 'tab-test-session'${NC}"
curl -X POST "$API_URL/sessions" \
  -H "Content-Type: application/json" \
  -d '{"name":"tab-test-session"}' \
  -s | jq .
echo ""

# Step 2: Create a browser using this session
echo -e "${YELLOW}Step 2: Creating browser 'test-browser-1' with session${NC}"
curl -X POST "$API_URL/browsers" \
  -H "Content-Type: application/json" \
  -d '{"name":"test-browser-1","config":{"sessionName":"tab-test-session","enableVnc":false}}' \
  -s | jq .
echo ""

sleep 2

# Step 3: Create multiple tabs in the browser
echo -e "${YELLOW}Step 3: Creating multiple tabs in the browser${NC}"

echo "Creating tab 1 - Navigate to example.com..."
curl -X POST "$API_URL/browsers/test-browser-1/tabs" \
  -H "Content-Type: application/json" \
  -d '{"tabId":"tab1","url":"https://example.com"}' \
  -s | jq .

sleep 1

echo "Creating tab 2 - Navigate to httpbin.org..."
curl -X POST "$API_URL/browsers/test-browser-1/tabs" \
  -H "Content-Type: application/json" \
  -d '{"tabId":"tab2","url":"https://httpbin.org"}' \
  -s | jq .

sleep 1

echo "Creating tab 3 - Navigate to wikipedia.org..."
curl -X POST "$API_URL/browsers/test-browser-1/tabs" \
  -H "Content-Type: application/json" \
  -d '{"tabId":"tab3","url":"https://en.wikipedia.org"}' \
  -s | jq .

echo ""
sleep 2

# Step 4: List tabs to verify they were created
echo -e "${YELLOW}Step 4: Listing tabs before deletion${NC}"
TABS_BEFORE=$(curl -X GET "$API_URL/browsers/test-browser-1/tabs" -s)
echo "$TABS_BEFORE" | jq .
TAB_COUNT_BEFORE=$(echo "$TABS_BEFORE" | jq '.total')
echo -e "${GREEN}Total tabs before deletion: $TAB_COUNT_BEFORE${NC}"
echo ""

# Step 5: Delete the browser (but keep the session)
echo -e "${YELLOW}Step 5: Deleting browser (session will be preserved)${NC}"
curl -X DELETE "$API_URL/browsers/test-browser-1" -s | jq .
echo ""

sleep 3

# Step 6: Recreate the browser with the same session
echo -e "${YELLOW}Step 6: Recreating browser 'test-browser-1' with same session${NC}"
curl -X POST "$API_URL/browsers" \
  -H "Content-Type: application/json" \
  -d '{"name":"test-browser-1","config":{"sessionName":"tab-test-session","enableVnc":false}}' \
  -s | jq .
echo ""

sleep 5

# Step 7: List tabs after recreation
echo -e "${YELLOW}Step 7: Listing tabs after recreation${NC}"
TABS_AFTER=$(curl -X GET "$API_URL/browsers/test-browser-1/tabs" -s)
echo "$TABS_AFTER" | jq .
TAB_COUNT_AFTER=$(echo "$TABS_AFTER" | jq '.total')
echo -e "${GREEN}Total tabs after recreation: $TAB_COUNT_AFTER${NC}"
echo ""

# Step 8: Verify the result
echo "=========================================="
echo "TEST RESULTS"
echo "=========================================="

if [ "$TAB_COUNT_AFTER" -ge "$TAB_COUNT_BEFORE" ]; then
  echo -e "${GREEN}✓ SUCCESS: Tabs were restored! ($TAB_COUNT_AFTER >= $TAB_COUNT_BEFORE)${NC}"
  echo ""
  echo "Restored tabs:"
  echo "$TABS_AFTER" | jq -r '.tabs[] | "  - [\(.tabId)] \(.title) - \(.url)"'
else
  echo -e "${RED}✗ FAILURE: Tabs were not restored properly ($TAB_COUNT_AFTER < $TAB_COUNT_BEFORE)${NC}"
fi

echo ""
echo "=========================================="

# Cleanup
echo -e "${YELLOW}Cleaning up test resources...${NC}"
curl -X DELETE "$API_URL/browsers/test-browser-1" -s > /dev/null
curl -X DELETE "$API_URL/sessions/tab-test-session" -s > /dev/null
echo -e "${GREEN}Cleanup complete${NC}"
