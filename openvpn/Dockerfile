FROM debian:latest

# Install OpenVPN and required utilities
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
    openvpn iproute2 curl dnsutils && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

COPY ./update-resolv-conf /etc/openvpn/update-resolv-conf
RUN chmod +x /etc/openvpn/update-resolv-conf
# Copy OpenVPN configuration
# Create directory for OpenVPN configuration
RUN mkdir -p /vpn

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]