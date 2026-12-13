FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    bubblewrap \
    sudo \
    build-essential \
    python3 \
    python3-venv \
    python3-pip \
    curl \
    ca-certificates \
    ripgrep \
    procps \
    bash \
  && rm -rf /var/lib/apt/lists/*

# Rename default uid/gid 1000 `node` user to `theserver` to match aletheia-worker-jail assumptions
RUN groupmod -n theserver node \
  && usermod -l theserver -d /home/theserver -m node \
  && mkdir -p /etc/sudoers.d \
  && echo "theserver ALL=(ALL) NOPASSWD: ALL" > /etc/sudoers.d/theserver \
  && chmod 0440 /etc/sudoers.d/theserver

# Prepare standard /srv/aletheia layout owned by theserver
RUN mkdir -p \
    /srv/aletheia/stack/durable-pi/apps/dpi-backend \
    /srv/aletheia/stack/durable-pi/apps/dpi-sdk \
    /srv/aletheia/stack/theia-nerve \
    /srv/aletheia/data/dpi \
    /srv/aletheia/data/kanban-artifacts \
    /srv/aletheia/worktrees \
    /srv/aletheia/external-repos \
    /srv/aletheia/prompts/specialists \
    /srv/aletheia/logs \
    /srv/aletheia/vault/ALETHEIORAMA \
  && chown -R theserver:theserver /srv/aletheia

COPY --chown=theserver:theserver ctx/theia-nerve /srv/aletheia/stack/theia-nerve
COPY --chown=theserver:theserver ctx/dpi-sdk /srv/aletheia/stack/durable-pi/apps/dpi-sdk
COPY --chown=theserver:theserver ctx/dpi-backend /srv/aletheia/stack/durable-pi/apps/dpi-backend
COPY entrypoint.sh /usr/local/bin/aletheia-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/aletheia-entrypoint.sh && chmod +x /usr/local/bin/aletheia-entrypoint.sh

USER theserver

RUN git config --global --add safe.directory '*' \
  && cd /srv/aletheia/stack/theia-nerve \
  && npm ci --no-audit --no-fund \
  && npm run build \
  && cp -f /srv/aletheia/stack/theia-nerve/prompts/POLICY.md /srv/aletheia/prompts/POLICY.md

RUN cd /srv/aletheia/stack/durable-pi/apps/dpi-sdk \
  && npm ci --no-audit --no-fund \
  && cd /srv/aletheia/stack/durable-pi/apps/dpi-backend \
  && npm ci --no-audit --no-fund

WORKDIR /srv/aletheia/stack/theia-nerve
EXPOSE 30190
ENTRYPOINT ["/usr/local/bin/aletheia-entrypoint.sh"]
