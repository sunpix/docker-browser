FROM debian:latest

# Install WireGuard and required utilities
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
    wireguard-tools iproute2 curl dnsutils iptables procps openresolv && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Create directory for WireGuard configuration
RUN mkdir -p /etc/wireguard

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
