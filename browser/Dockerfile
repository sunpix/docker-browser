# Use a lightweight base image
FROM node:18-slim

# Set environment variables
ENV DEBIAN_FRONTEND=noninteractive

ENV API_PORT=3000

ENV TZ=Europe/Amsterdam

# Install dependencies
RUN apt update && apt install -y \
    curl wget unzip git nano \
    x11vnc xvfb openbox \
    websockify novnc autocutsel \
    xdotool xautomation wmctrl \
    python3 make g++ \
    && apt clean && rm -rf /var/lib/apt/lists/*

RUN curl -fsS https://dl.brave.com/install.sh | sh

# Create a non-root user dynamically
ARG PUID=1000
ARG PGID=1000
ARG UNAME=user

RUN groupadd -g $PGID -o user
RUN useradd -m -u $PUID -g $PGID -o -s /bin/bash user

COPY server /home/user/browser/server
RUN chown -R user:user /home/user/browser/server

# Hardened openbox config: no desktop menu, no keybindings
# Stored in /opt/openbox-config because ~/.config is a Docker volume mount
COPY openbox-config /opt/openbox-config

USER user

# Set up workspace
WORKDIR /home/user/browser

# Run npm install
RUN cd /home/user/browser/server && npm install

USER root

# Copy startup scripts
COPY entrypoint.sh /home/user/browser/entrypoint.sh
COPY startup.sh /home/user/browser/startup.sh
RUN chmod +x /home/user/browser/entrypoint.sh
RUN chmod +x /home/user/browser/startup.sh

# Expose API port (VNC is tunneled through the API proxy)
EXPOSE $API_PORT

# Start everything when the container runs
CMD ["/home/user/browser/entrypoint.sh"]