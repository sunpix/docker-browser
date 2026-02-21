#!/bin/bash

# FrontBrowser v3 — CDP Remote Access Management Script
# Usage: ./app.sh [command]

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Project configuration
PROJECT_NAME="frontbrowser"

# Load environment variables if .env exists
if [ -f .env ]; then
    export $(grep -v '^#' .env | xargs)
fi

# Use API_URL from env or default to localhost
API_URL="${API_URL:-http://localhost:9941}"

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
    echo -e "${GREEN}FrontBrowser v3 — CDP Remote Access${NC}"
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
    echo -e "  ${GREEN}install${NC}        Install/update dependencies"
    echo ""
    echo -e "  ${GREEN}logs${NC}           Show logs from all services"
    echo -e "  ${GREEN}logs-browser${NC}   Show logs from browser service only"
    echo ""
    echo -e "  ${GREEN}status${NC}         Show status of all services"
    echo -e "  ${GREEN}health${NC}         Check CDP proxy health"
    echo ""
    echo -e "  ${GREEN}shell${NC}          Get shell access to browser container"
    echo ""
    echo -e "  ${GREEN}clean${NC}          Stop and remove containers, networks"
    echo -e "  ${GREEN}clean-all${NC}      Stop and remove containers, networks, volumes, images"
    echo ""
    echo -e "  ${GREEN}dev${NC}            Development mode (start + follow logs)"
    echo -e "  ${GREEN}help${NC}           Show this help message"
    echo ""
    echo -e "${YELLOW}Examples:${NC}"
    echo "  ./app.sh start        # Start the application"
    echo "  ./app.sh logs         # View logs"
    echo "  ./app.sh health       # Check if CDP proxy is responding"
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
    echo -e "  ${GREEN}CDP Proxy:${NC} ${API_URL}"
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

install_deps() {
    log_info "Installing dependencies..."
    docker compose exec browser bash -c "cd /home/user/browser/server && npm install"
    log_success "Dependencies installed"
}

show_logs() {
    log_info "Showing logs from all services (Ctrl+C to exit)..."
    docker compose logs -f
}

show_logs_browser() {
    log_info "Showing logs from browser service (Ctrl+C to exit)..."
    docker compose logs -f browser
}

show_status() {
    log_info "Service status:"
    echo ""
    docker compose ps
    echo ""

    # Check if CDP proxy is accessible (health endpoint requires no auth)
    if curl -s "${API_URL}/health" > /dev/null 2>&1; then
        echo -e "  ${GREEN}✓${NC} CDP Proxy (${API_URL}) - ${GREEN}HEALTHY${NC}"
    else
        echo -e "  ${RED}✗${NC} CDP Proxy (${API_URL}) - ${RED}NOT RESPONDING${NC}"
    fi
}

health_check() {
    log_info "Performing health check..."
    echo ""

    # Check CDP proxy health endpoint
    if response=$(curl -s "${API_URL}/health" 2>/dev/null); then
        log_success "CDP Proxy is responding"
        echo "Response: $(echo "$response" | jq -c . 2>/dev/null || echo "$response")"
    else
        log_error "CDP Proxy is not responding at ${API_URL}"
    fi

    echo ""
}

get_shell() {
    log_info "Opening shell in browser container..."
    docker compose exec browser /bin/bash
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
        "install")
            install_deps
            ;;
        "logs")
            show_logs
            ;;
        "logs-browser")
            show_logs_browser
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
