#!/bin/bash

# Test runner script
# Runs all test suites and provides summary

# Colors
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

TEST_DIR="$(dirname "$0")"
TOTAL_SUITES=0
PASSED_SUITES=0
FAILED_SUITES=0

echo -e "${GREEN}Browser API Test Runner${NC}"
echo "========================="

# Check if API is running
echo -e "${BLUE}Checking API availability...${NC}"
if ! curl -s "http://localhost:9941/status" > /dev/null 2>&1; then
    echo -e "${RED}Error: API is not responding on http://localhost:9941${NC}"
    echo -e "${YELLOW}Please start the services first:${NC} ./app.sh start"
    exit 1
fi
echo -e "${GREEN}✓ API is responding${NC}"
echo ""

# Function to run a test suite
run_test_suite() {
    local test_file="$1"
    local suite_name="$2"
    
    echo -e "${BLUE}Running: $suite_name${NC}"
    echo "----------------------------------------"
    
    TOTAL_SUITES=$((TOTAL_SUITES + 1))
    
    if bash "$TEST_DIR/$test_file"; then
        PASSED_SUITES=$((PASSED_SUITES + 1))
        echo -e "${GREEN}✓ $suite_name PASSED${NC}"
    else
        FAILED_SUITES=$((FAILED_SUITES + 1))
        echo -e "${RED}✗ $suite_name FAILED${NC}"
    fi
    
    echo ""
}

# Run all test suites
for test_file in "$TEST_DIR"/test-*.sh; do
    suite_name=$(basename "$test_file" .sh | sed 's/^test-//; s/-/ /g; s/\b\(.\)/\u\1/g')
    run_test_suite "$(basename "$test_file")" "$suite_name"
done

# Final summary
echo "========================================="
echo -e "${BLUE}Test Suite Summary${NC}"
echo "Total suites: $TOTAL_SUITES"
echo -e "Passed: ${GREEN}$PASSED_SUITES${NC}"

if [ $FAILED_SUITES -gt 0 ]; then
    echo -e "Failed: ${RED}$FAILED_SUITES${NC}"
    echo ""
    echo -e "${RED}Some test suites failed!${NC}"
    exit 1
else
    echo -e "Failed: ${GREEN}0${NC}"
    echo ""
    echo -e "${GREEN}All test suites passed!${NC} 🎉"
    exit 0
fi