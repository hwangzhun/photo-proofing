FROM node:24.22.3-trixie-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@11.25.0 && apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile && pnpm db:generate
COPY . .
ARG S3_PUBLIC_ENDPOINT=""
ARG S3_BUCKET=photo-proofing
ARG OSS_CUSTOM_ENDPOINTS=""
ENV S3_PUBLIC_ENDPOINT=$S3_PUBLIC_ENDPOINT S3_BUCKET=$S3_BUCKET OSS_CUSTOM_ENDPOINTS=$OSS_CUSTOM_ENDPOINTS
ENV GO_BACKEND_URL=http://127.0.0.1:8080
RUN pnpm build

FROM golang:1.27.4-trixie AS backend-build
RUN apt-get update && apt-get install -y --no-install-recommends libvips-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/*.go ./
RUN CGO_ENABLED=1 go build -trimpath -ldflags="-s -w" -o /proofing .

FROM node:24.22.3-trixie-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libvips42t64 fonts-noto-cjk tini && rm -rf /var/lib/apt/lists/*
ARG APP_VERSION=dev
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Photo Proofing" \
      org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$VCS_REF
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
ENV GO_BACKEND_URL=http://127.0.0.1:8080 GO_BIND=0.0.0.0:8080 MIGRATIONS_DIR=/app/migrations WORKER_HEALTH_FILE=/tmp/proofing-worker-health
COPY --chown=node:node --from=build /app/.next/standalone ./
COPY --chown=node:node --from=build /app/.next/static ./.next/static
COPY --chown=node:node --from=build /app/public ./public
COPY --from=backend-build /proofing /usr/local/bin/proofing
COPY --chown=node:node prisma/migrations ./migrations
COPY docker/entrypoint.sh /usr/local/bin/proofing-entrypoint
RUN chmod 755 /usr/local/bin/proofing-entrypoint
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=10s --start-period=60s --retries=6 CMD ["proofing-entrypoint", "health"]
ENTRYPOINT ["/usr/bin/tini", "--", "proofing-entrypoint"]
CMD ["serve"]
