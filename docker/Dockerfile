# noet: the web app and the devsync relay in one image. Build from the repo root:
#   docker compose -f docker/compose.yaml up -d --build

# ---- stage the web app with the same file list and version stamping every deploy uses
FROM node:24-bookworm-slim AS app
WORKDIR /src
COPY source-app/ source-app/
COPY scripts/stage-bundle.sh scripts/
COPY docker/build/sed /usr/local/bin/sed
COPY docker/sync-config.js docker/sync-config.js
RUN bash scripts/stage-bundle.sh /out "docker-$(date -u +%Y%m%d%H%M%S)" --sync-config docker/sync-config.js \
 && rm /out/.bundle-files

# ---- optional: the MCP program for AI agents (compose profile "mcp"). Its own target and image; the
# web image below does not contain it.
FROM node:24-bookworm-slim AS mcp
WORKDIR /opt/noet-mcp/mcp
# exact versions and checksums from the lockfile; no install scripts run as root
COPY mcp/package.json mcp/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY mcp/index.js mcp/device.js mcp/note-ref.js mcp/search.js mcp/supabase-config.js ./
COPY source-app/noet-devsync-engine.js ../source-app/
RUN install -d -o node -g node -m 0700 /mcp-data
ENV NOET_AUTH=device NOET_MCP_DATA=/mcp-data
USER node
VOLUME /mcp-data
CMD ["node", "index.js", "daemon"]

# ---- Apache + PHP: static files, plus relay.php under /v1/
FROM php:8.4-apache-bookworm
COPY docker/vendor/devsync/ /opt/noet-relay/
RUN cd /opt/noet-relay && sha256sum -c relay.php.sha256
COPY docker/relay.config.php /opt/noet-relay/relay.config.php
COPY docker/apache.conf /etc/apache2/sites-available/000-default.conf
COPY docker/php.ini /usr/local/etc/php/conf.d/noet.ini
COPY docker/entrypoint.sh /usr/local/bin/noet-entrypoint
RUN a2enmod headers >/dev/null \
 && printf 'ServerName localhost\nServerTokens Prod\nServerSignature Off\n' > /etc/apache2/conf-enabled/noet.conf \
 && install -d -o www-data -g www-data -m 0700 /data
COPY --from=app /out/ /var/www/html/
VOLUME /data
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --start-interval=1s \
  CMD curl -fsS http://127.0.0.1/v1/info >/dev/null && curl -fsS -o /dev/null http://127.0.0.1/Notes.dc.html
ENTRYPOINT ["noet-entrypoint"]
