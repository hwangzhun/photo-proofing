FROM node:24.22.3-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@11.25.0 && apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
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
RUN pnpm build

FROM base AS runtime
ENV NODE_ENV=production
COPY --chown=node:node --from=build /app /app
USER node
EXPOSE 3000
CMD ["pnpm", "start", "--hostname", "0.0.0.0"]
