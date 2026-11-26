FROM golang:1.27.4-trixie AS build
RUN apt-get update && apt-get install -y --no-install-recommends libvips-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/*.go ./
RUN CGO_ENABLED=1 go build -trimpath -ldflags="-s -w" -o /proofing .

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libvips42t64 fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /proofing /usr/local/bin/proofing
COPY prisma/migrations ./migrations
ARG APP_VERSION=dev
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Photo Proofing Backend" \
      org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$VCS_REF
ENV MIGRATIONS_DIR=/app/migrations GO_BIND=0.0.0.0:8080 WORKER_HEALTH_FILE=/tmp/proofing-worker-health
USER 10001:10001
ENTRYPOINT ["proofing"]
CMD ["api"]
