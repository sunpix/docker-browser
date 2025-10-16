#!/bin/bash

# Quick Stealth Test Script
# Tests browser stealth by visiting bot detection sites

API_URL="${API_URL:-http://localhost:9941}"
BROWSER_NAME="stealth-quick-test-$(date +%s)"

echo "🔍 Testing Browser Stealth Configuration"
echo "========================================="
echo ""

# Create browser
echo "📦 Creating test browser..."
response=$(curl -s -X POST "$API_URL/browsers" \
  -H "Content-Type: application/json" \
  -d "{\"name\": \"$BROWSER_NAME\", \"config\": {\"enableVnc\": true}}")

echo "$response" | jq '.' 2>/dev/null || echo "$response"

vnc_url=$(echo "$response" | jq -r '.vnc.url' 2>/dev/null)
if [ ! -z "$vnc_url" ] && [ "$vnc_url" != "null" ]; then
  echo ""
  echo "🖥️  VNC URL: $vnc_url"
  echo "   You can watch the test in real-time!"
fi

echo ""
echo "🌐 Navigating to deviceandbrowserinfo.com bot detection..."
curl -s -X POST "$API_URL/browsers/$BROWSER_NAME/navigate" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://deviceandbrowserinfo.com/are_you_a_bot"}' | jq '.' 2>/dev/null

echo ""
echo "⏳ Waiting 10 seconds for detection tests to complete..."
for i in {5..1}; do
  echo -n "   $i... "
  sleep 1
done
echo "done!"

echo ""
echo "📄 Getting page content as markdown..."
markdown_response=$(curl -s -X POST "$API_URL/browsers/$BROWSER_NAME/get/markdown" -H "Content-Type: application/json")
markdown_content=$(echo "$markdown_response" | jq -r '.markdown' 2>/dev/null)

# Save markdown
markdown_file="/tmp/stealth-test-$(date +%s).md"
echo "$markdown_content" > "$markdown_file"
echo "✅ Markdown saved: $markdown_file"

echo ""
echo "🔍 Analysis Results:"
echo "===================="

# Check for bot detection
if echo "$markdown_content" | grep -qi "you are a bot\|bot detected\|automation detected"; then
  echo "❌ FAILED: Browser was detected as a bot!"
  echo ""
  echo "   The browser failed stealth checks."
elif echo "$markdown_content" | grep -qi "you are not a bot\|not detected\|human"; then
  echo "✅ PASSED: Browser appears human!"
  echo ""
  echo "   The browser passed stealth checks."
else
  echo "⚠️  UNKNOWN: Could not determine result"
  echo ""
  echo "   Manual review recommended. Check the saved file:"
fi

echo ""
echo "📊 Navigator Properties Check:"
echo "=============================="

# Create a check tab and test navigator properties
curl -s -X POST "$API_URL/browsers/$BROWSER_NAME/tabs" \
  -H "Content-Type: application/json" \
  -d '{"tabId": "check"}' > /dev/null

check_url='data:text/html,<html><body><pre id="info"></pre><script>document.getElementById("info").textContent="webdriver: "+navigator.webdriver+"\nhardwareConcurrency: "+navigator.hardwareConcurrency+"\ndeviceMemory: "+navigator.deviceMemory+"\nlanguages: "+navigator.languages.join(", ")+"\nplatform: "+navigator.platform+"\nuserAgent: "+navigator.userAgent;</script></body></html>'

# Use jq to properly escape the URL in JSON
curl -s -X POST "$API_URL/browsers/$BROWSER_NAME/navigate" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg url "$check_url" --arg tabId "check" '{url: $url, tabId: $tabId}')" > /dev/null

sleep 2

props=$(curl -s -X POST "$API_URL/browsers/$BROWSER_NAME/get/text" \
  -H "Content-Type: application/json" \
  -d '{"tabId": "check"}' | jq -r '.text' 2>/dev/null)
echo "$props"

echo ""
echo "🧹 Cleaning up..."
curl -s -X DELETE "$API_URL/browsers/$BROWSER_NAME" > /dev/null
echo "✅ Test browser deleted"

echo ""
echo "📁 Output File:"
echo "   Markdown: $markdown_file"
echo ""
echo "To copy from Docker container:"
echo "   docker cp <container_name>:$markdown_file ."
echo ""
echo "🎉 Test complete!"
