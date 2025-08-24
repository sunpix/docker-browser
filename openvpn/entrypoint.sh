#!/bin/bash

# Trap SIGTERM to force fast shutdown
trap 'killall openvpn; exit 0' SIGTERM SIGINT

# Start OpenVPN
openvpn --config /vpn/client.ovpn --auth-nocache &

# Wait for OpenVPN process
wait $!