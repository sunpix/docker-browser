# Use a lightweight base image
FROM node:18-slim

# Set environment variables
ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:99

ENV API_PORT=3000
ENV NOVNC_PORT=8080
ENV VNC_PORT=5900

ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV TZ=Europe/Amsterdam

# Install dependencies
RUN apt update && apt install -y \
    curl wget unzip git nano \
    x11vnc xvfb openbox \
    websockify novnc autocutsel \
    xdotool xautomation wmctrl \
    && apt clean && rm -rf /var/lib/apt/lists/*

RUN curl -fsS https://dl.brave.com/install.sh | sh

# Create a non-root user dynamically
ARG PUID=1000
ARG PGID=1000
ARG UNAME=user

RUN groupadd -g $PGID -o user
RUN useradd -m -u $PUID -g $PGID -o -s /bin/bash user

# Install Puppeteer
# RUN npm init -y
# RUN npm install puppeteer puppeteer-real-browser puppeteer-extra puppeteer-extra-plugin-stealth express

COPY api /home/user/browser/api
RUN chown -R user:user /home/user/browser/api

USER user

# Set up workspace
WORKDIR /home/user/browser

# Run npm install
RUN cd /home/user/browser/api && npm install

USER root

# Copy startup scripts
COPY entrypoint.sh /home/user/browser/entrypoint.sh
COPY startup.sh /home/user/browser/startup.sh
COPY resize-display.sh /home/user/browser/resize-display.sh

RUN chmod +x /home/user/browser/entrypoint.sh
RUN chmod +x /home/user/browser/startup.sh
RUN chmod +x /home/user/browser/resize-display.sh

# Expose noVNC
EXPOSE $NOVNC_PORT $API_PORT $VNC_PORT

# Start everything when the container runs
CMD ["/home/user/browser/entrypoint.sh"]