WireGuard Configuration for Mullvad VPN
========================================

To use WireGuard with Mullvad, you need to download a WireGuard configuration file:

1. Go to https://mullvad.net/en/account/#/wireguard-config/
2. Log in with your Mullvad account
3. Generate a new WireGuard configuration
4. Download the configuration file and save it as: wg0.conf
5. Place the wg0.conf file in this directory (wireguard/mullvad/)

The configuration file should look something like this:

[Interface]
PrivateKey = <your-private-key>
Address = <your-ipv4-address>/32,<your-ipv6-address>/128
DNS = 10.64.0.1

[Peer]
PublicKey = <mullvad-public-key>
AllowedIPs = 0.0.0.0/0,::0/0
Endpoint = <server-address>:<port>

Once you have placed the wg0.conf file here, you can start the services with:
./app.sh start
