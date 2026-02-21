FROM debian:latest

# Install WireGuard and required utilities
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
    wireguard-tools iproute2 curl dnsutils iptables procps openresolv \
    jq socat gcc make git && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Build microsocks from source (lightweight SOCKS5 proxy)
RUN git clone https://github.com/rofl0r/microsocks.git /tmp/microsocks && \
    cd /tmp/microsocks && make && cp microsocks /usr/local/bin/ && \
    rm -rf /tmp/microsocks

# Create directory for WireGuard configuration
RUN mkdir -p /etc/wireguard

COPY vpn-slots.sh /vpn-slots.sh
COPY vpn-api.sh /vpn-api.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh /vpn-slots.sh /vpn-api.sh

ENTRYPOINT ["/entrypoint.sh"]
