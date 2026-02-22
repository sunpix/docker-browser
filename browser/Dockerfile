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
    # Fonts — a real Linux desktop has 20-50+ fonts, Docker default is 2
    fonts-liberation fonts-liberation2 \
    fonts-noto fonts-noto-cjk fonts-noto-color-emoji fonts-noto-mono \
    fonts-dejavu-core fonts-dejavu-extra \
    fonts-freefont-ttf fonts-freefont-otf \
    fonts-roboto \
    fonts-droid-fallback \
    fonts-opensymbol \
    fonts-crosextra-carlito fonts-crosextra-caladea \
    fonts-crosextra-carlito fonts-croscore \
    fonts-open-sans fonts-lato \
    fonts-firacode \
    fonts-hack fonts-inconsolata \
    fontconfig \
    # SwiftShader for software WebGL rendering
    libegl1-mesa libgl1-mesa-dri libgles2-mesa \
    && fc-cache -fv \
    && apt clean && rm -rf /var/lib/apt/lists/*

# Install Microsoft core fonts (Arial, Times New Roman, Courier New, Georgia, Verdana, etc.)
RUN echo "deb http://deb.debian.org/debian bookworm contrib" >> /etc/apt/sources.list.d/contrib.list \
    && echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections \
    && apt update && apt install -y ttf-mscorefonts-installer \
    && fc-cache -fv \
    && apt clean && rm -rf /var/lib/apt/lists/*

RUN curl -fsS https://dl.brave.com/install.sh | sh

# Create a non-root user dynamically
ARG PUID=1000
ARG PGID=1000
ARG UNAME=user

RUN groupadd -g $PGID -o user
RUN useradd -m -u $PUID -g $PGID -o -s /bin/bash user

# Hardened openbox config: no desktop menu, no keybindings
# Stored in /opt/openbox-config because ~/.config is a Docker volume mount
COPY openbox-config /opt/openbox-config

# Pre-install deps into image layer (used to seed the node_modules volume)
COPY server/package.json server/package-lock.json /opt/server-deps/
RUN cd /opt/server-deps && npm install --legacy-peer-deps

# Set up workspace
WORKDIR /home/user/browser

# Copy startup scripts
COPY entrypoint.sh /home/user/browser/entrypoint.sh
COPY startup.sh /home/user/browser/startup.sh
RUN chmod +x /home/user/browser/entrypoint.sh
RUN chmod +x /home/user/browser/startup.sh

# Expose API port (VNC is tunneled through the API proxy)
EXPOSE $API_PORT

# Start everything when the container runs
CMD ["/home/user/browser/entrypoint.sh"]