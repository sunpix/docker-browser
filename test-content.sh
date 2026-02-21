#!/bin/bash
# Test content extraction across multiple sites
# Fetches article + full page markdown for each URL and saves to content/

set -euo pipefail

API_KEY="frontbrowser_secure_key_change_me"
BASE="http://localhost:9941"
CONTENT_DIR="$(dirname "$0")/content"

# List of test URLs
URLS=(
  "https://news.ycombinator.com"
  "https://en.wikipedia.org/wiki/Hacker_News"
  "https://github.com/trending"
  "https://www.reuters.com"
  "https://nos.nl"
  "https://www.worldometers.info/world-population/"
  "https://arstechnica.com"
  "https://lobste.rs"
  "https://stackoverflow.com/questions/tagged/javascript"
  "https://www.bbc.com/news"
  "https://tweakers.net"
  "https://www.nytimes.com"
)

# Clean and create output dir
rm -rf "$CONTENT_DIR"
mkdir -p "$CONTENT_DIR"

total=${#URLS[@]}
i=0

for url in "${URLS[@]}"; do
  i=$((i + 1))

  # Derive folder name from domain
  domain=$(echo "$url" | sed -E 's|https?://([^/]+).*|\1|' | sed 's/^www\.//')
  dir="$CONTENT_DIR/$domain"
  mkdir -p "$dir"

  echo "[$i/$total] $domain"

  # Fetch article markdown
  echo "  -> article..."
  http_code=$(curl -s -o "$dir/article.md" -w "%{http_code}" \
    -H "X-API-Key: $API_KEY" \
    "$BASE/get/content?format=markdown&scope=article&url=$(python3 -c "import urllib.parse; print(urllib.parse.quote('$url', safe=''))")" \
    --max-time 30 2>/dev/null) || http_code="timeout"
  echo "     $http_code ($(wc -c < "$dir/article.md" | tr -d ' ') bytes)"

  # Fetch full page markdown
  echo "  -> full..."
  http_code=$(curl -s -o "$dir/full.md" -w "%{http_code}" \
    -H "X-API-Key: $API_KEY" \
    "$BASE/get/content?format=markdown&scope=full&url=$(python3 -c "import urllib.parse; print(urllib.parse.quote('$url', safe=''))")" \
    --max-time 30 2>/dev/null) || http_code="timeout"
  echo "     $http_code ($(wc -c < "$dir/full.md" | tr -d ' ') bytes)"

  echo ""
done

echo "Done! Results in $CONTENT_DIR/"
echo ""
# Summary
echo "--- Summary ---"
for dir in "$CONTENT_DIR"/*/; do
  name=$(basename "$dir")
  article_size=$(wc -c < "$dir/article.md" 2>/dev/null | tr -d ' ')
  full_size=$(wc -c < "$dir/full.md" 2>/dev/null | tr -d ' ')
  printf "%-45s article: %6s bytes  full: %6s bytes\n" "$name" "$article_size" "$full_size"
done
