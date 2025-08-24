#!/bin/bash

# Browser Automation Project Management Script
# Usage: ./app.sh [command]

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Project configuration
PROJECT_NAME="browser-automation"

# Load environment variables if .env exists
if [ -f .env ]; then
    export $(grep -v '^#' .env | xargs)
fi

# Use API_URL from env or default to localhost
API_URL="${API_URL:-http://localhost:9941}"
# Extract just the port from the URL for backward compatibility
PUPPETEER_PORT=$(echo "$API_URL" | grep -oE '[0-9]+$' || echo "9941")

# Helper functions
log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

show_help() {
    echo -e "${GREEN}Browser Automation Project Manager${NC}"
    echo ""
    echo -e "${BLUE}Usage:${NC} ./app.sh [command]"
    echo ""
    echo -e "${YELLOW}Available Commands:${NC}"
    echo ""
    echo -e "  ${GREEN}start${NC}          Start all services (docker-compose up -d)"
    echo -e "  ${GREEN}stop${NC}           Stop all services (docker-compose down)"
    echo -e "  ${GREEN}restart${NC}        Restart all services"
    echo -e "  ${GREEN}build${NC}          Build/rebuild containers"
    echo -e "  ${GREEN}rebuild${NC}        Force rebuild containers (no cache)"
    echo ""
    echo -e "  ${GREEN}test${NC}           Run all API tests (bash/curl based)"
    echo -e "  ${GREEN}test [name]${NC}    Run specific test (e.g. 'test basic-api', 'test active-tabs')"
    echo -e "  ${GREEN}install${NC}        Install/update dependencies"
    echo ""
    echo -e "  ${GREEN}logs${NC}           Show logs from all services"
    echo -e "  ${GREEN}logs-puppeteer${NC} Show logs from puppeteer service only"
    echo ""
    echo -e "  ${GREEN}status${NC}         Show status of all services"
    echo -e "  ${GREEN}health${NC}         Check API health"
    echo ""
    echo -e "  ${GREEN}shell${NC}          Get shell access to puppeteer container"
    echo ""
    echo -e "  ${GREEN}clean${NC}          Stop and remove containers, networks"
    echo -e "  ${GREEN}clean-all${NC}      Stop and remove containers, networks, volumes, images"
    echo ""
    echo -e "  ${GREEN}dev${NC}            Development mode (start + follow logs)"
    echo -e "  ${GREEN}help${NC}           Show this help message"
    echo ""
    echo -e "${YELLOW}Examples:${NC}"
    echo "  ./app.sh start        # Start the application"
    echo "  ./app.sh test         # Run tests"
    echo "  ./app.sh logs         # View logs"
    echo "  ./app.sh health       # Check if APIs are responding"
}

check_docker() {
    if ! command -v docker &> /dev/null; then
        log_error "Docker is not installed or not in PATH"
        exit 1
    fi
    
    if ! docker info &> /dev/null; then
        log_error "Docker daemon is not running"
        exit 1
    fi
}

check_compose() {
    if ! docker compose version &> /dev/null; then
        log_error "Docker Compose is not available"
        exit 1
    fi
}

start_services() {
    log_info "Starting all services..."
    docker compose up -d
    log_success "Services started"
    echo ""
    echo -e "  ${GREEN}Puppeteer API:${NC} ${API_URL}"
    echo ""
    log_info "Use './app.sh logs' to view logs or './app.sh health' to check status"
}

stop_services() {
    log_info "Stopping all services..."
    docker compose down
    log_success "Services stopped"
}

restart_services() {
    log_info "Restarting all services..."
    docker compose down
    docker compose up -d
    log_success "Services restarted"
}

build_services() {
    log_info "Building services..."
    docker compose build
    log_success "Build completed"
}

rebuild_services() {
    log_info "Force rebuilding services (no cache)..."
    docker compose build --no-cache
    log_success "Rebuild completed"
}

run_tests() {
    log_info "Running all API tests..."
    if [ ! -f "tests/run.sh" ]; then
        log_error "Test runner not found at tests/run.sh"
        exit 1
    fi
    
    ./tests/run.sh
    if [ $? -eq 0 ]; then
        log_success "All tests completed successfully"
    else
        log_error "Some tests failed"
        exit 1
    fi
}

run_specific_test() {
    local test_name="$1"
    local test_file="tests/test-${test_name}.sh"
    
    log_info "Running ${test_name} tests..."
    
    if [ ! -f "$test_file" ]; then
        log_error "Test file not found: $test_file"
        log_info "Available tests:"
        for test in tests/test-*.sh; do
            if [ -f "$test" ]; then
                basename "$test" .sh | sed 's/test-/  - /'
            fi
        done
        exit 1
    fi
    
    "./$test_file"
    if [ $? -eq 0 ]; then
        log_success "${test_name} tests completed successfully"
    else
        log_error "${test_name} tests failed"
        exit 1
    fi
}

install_deps() {
    log_info "Installing dependencies..."
    docker run --rm -v "$(pwd)/puppeteer/src:/app" -w /app node:18 npm install
    log_success "Dependencies installed"
}

show_logs() {
    log_info "Showing logs from all services (Ctrl+C to exit)..."
    docker compose logs -f
}

show_logs_puppeteer() {
    log_info "Showing logs from puppeteer service (Ctrl+C to exit)..."
    docker compose logs -f puppeteer
}


show_status() {
    log_info "Service status:"
    echo ""
    docker compose ps
    echo ""
    
    # Check if ports are accessible
    if curl -s "${API_URL}/tab/list" > /dev/null 2>&1; then
        echo -e "  ${GREEN}✓${NC} Puppeteer API (${API_URL}) - ${GREEN}HEALTHY${NC}"
    else
        echo -e "  ${RED}✗${NC} Puppeteer API (${API_URL}) - ${RED}NOT RESPONDING${NC}"
    fi
}

health_check() {
    log_info "Performing health check..."
    echo ""
    
    # Check Puppeteer API
    if response=$(curl -s "${API_URL}/tab/list" 2>/dev/null); then
        log_success "Puppeteer API is responding"
        echo "Response: $(echo "$response" | jq -c . 2>/dev/null || echo "$response")"
    else
        log_error "Puppeteer API is not responding at ${API_URL}"
    fi
    
    echo ""

}

get_shell() {
    log_info "Opening shell in puppeteer container..."
    docker compose exec puppeteer /bin/sh
}

clean_project() {
    log_info "Cleaning up containers and networks..."
    docker compose down --remove-orphans
    docker system prune -f
    log_success "Cleanup completed"
}

clean_all() {
    log_warn "This will remove containers, networks, volumes, and images"
    read -p "Are you sure? (y/N): " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        log_info "Deep cleaning..."
        docker compose down --volumes --remove-orphans
        docker system prune -af --volumes
        log_success "Deep cleanup completed"
    else
        log_info "Cleanup cancelled"
    fi
}

dev_mode() {
    log_info "Starting development mode..."
    docker compose up -d
    log_success "Services started, following logs (Ctrl+C to stop following logs)"
    echo ""
    docker compose logs -f
}

# Main script logic
main() {
    # Check prerequisites
    check_docker
    check_compose
    
    # Handle commands
    case "${1:-help}" in
        "start")
            start_services
            ;;
        "stop")
            stop_services
            ;;
        "restart")
            restart_services
            ;;
        "build")
            build_services
            ;;
        "rebuild")
            rebuild_services
            ;;
        "test")
            if [ -n "$2" ]; then
                run_specific_test "$2"
            else
                run_tests
            fi
            ;;
        "install")
            install_deps
            ;;
        "logs")
            show_logs
            ;;
        "logs-puppeteer")
            show_logs_puppeteer
            ;;
        "status")
            show_status
            ;;
        "health")
            health_check
            ;;
        "shell")
            get_shell
            ;;
        "clean")
            clean_project
            ;;
        "clean-all")
            clean_all
            ;;
        "dev")
            dev_mode
            ;;
        "help"|"--help"|"-h"|"")
            show_help
            ;;
        *)
            log_error "Unknown command: $1"
            echo ""
            show_help
            exit 1
            ;;
    esac
}

# Run main function with all arguments
main "$@"