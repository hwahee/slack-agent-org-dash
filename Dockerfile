# Multi-stage build: the final image contains ONLY the built artifacts —
# the server bundle (which embeds the built client) and the migration runner.

FROM oven/bun:1.4.2 AS build
WORKDIR /app

# Install with a frozen lockfile first, so source changes don't bust the layer.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --ignore-scripts

COPY . .
RUN bun run build

FROM oven/bun:1.4.2-slim AS runtime
WORKDIR /app
ENV APP_ENV=production
ENV PORT=40010
# Uploads in memory, like the default DB_DRIVER=memory: a restart loses them with
# their rows. A stopgap until each environment's storage is decided
# (docs/upgrade-guides/2026-11-file-storage.md §3); the runtime does not upload yet.
ENV STORAGE_DRIVER=memory
# Data and control planes listen on every interface inside the container.
ENV TESTBED_BIND_HOST=0.0.0.0
# The product's data folder, mounted read-only (docs/spec.md §11 M4):
#   -v ~/Agent/slack-agent-org/data:/data:ro
# Without the mount the agent core reads nothing and reports `absent`.
ENV AGENT_DATA_DIR=/data

COPY --from=build /app/dist ./dist
COPY --from=build /app/migrations ./migrations
# Synthetic agent data: the agent-fixture smoke scenario reads fixtures/agent-data (docs/spec.md §11 M4).
COPY --from=build /app/fixtures ./dist/fixtures

# 40010: dashboard + control plane (the agent core opens no data-plane port)
EXPOSE 40010

# The bundled client assets are resolved relative to the working directory.
WORKDIR /app/dist

# Apply migrations with: docker compose run app bun migrate.js
CMD ["bun", "index.js"]
