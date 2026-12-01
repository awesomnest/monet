# syntax=docker/dockerfile:1
# Both are multi-platform. Use EL9 PostgreSQL 16 clients, which link against the UBI 9 libraries.
FROM quay.io/sclorg/postgresql-16-c9s@sha256:56a437f04fbd3726879dbebaf9d751c58b7c41962b326e1b3352f515bf9f1892 AS postgres-client
FROM docker.io/rclone/rclone:1.76.0@sha256:7cbeec24a44f206067597c0368be4de90ae19a64d5113c7d1938bd737a81e466 AS rclone

# Stage 1: Build NestJS & generate Prisma client
FROM registry.access.redhat.com/ubi9/nodejs-22:latest AS builder

USER 0
WORKDIR /opt/app-root/src

# Copy package configs
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/

# Install all dependencies (including devDependencies)
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts

# Copy API files and Prisma schema
COPY apps/api ./apps/api

# Generate Prisma client and build API
RUN npx prisma generate --schema=apps/api/prisma/schema.prisma && \
    npm run build -w apps/api

# Install production dependencies only in a separate folder for clean runner copy
WORKDIR /opt/app-root/src/prod-deps
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace=@monet/api --ignore-scripts && \
    npx prisma generate --schema=../apps/api/prisma/schema.prisma

# Stage 2: Production runtime image
FROM registry.access.redhat.com/ubi9/nodejs-22-minimal:latest

USER 0
# Hardening: Upgrade OS packages to pull down the latest security patches.
# Passing a daily OS_PATCH_DATE from CI invalidates only this runtime patch layer (keeping Stage 1 npm/build cache warm).
ARG OS_PATCH_DATE=""
RUN : "${OS_PATCH_DATE}" && microdnf upgrade -y && microdnf clean all
COPY --from=postgres-client /usr/bin/pg_dump /usr/bin/pg_restore /usr/local/bin/
COPY --from=postgres-client /usr/lib64/libpq.so.private16-5* /usr/lib64/
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
RUN mkdir -p /var/lib/monet/backups && chown 1001:0 /var/lib/monet/backups && chmod 0700 /var/lib/monet/backups
USER 1001
RUN pg_dump --version && pg_restore --version && rclone version

WORKDIR /opt/app-root/src

# Copy production node_modules and Prisma client
COPY --from=builder /opt/app-root/src/prod-deps/node_modules ./node_modules
# Give the non-root process access even when the source checkout has a restrictive umask.
COPY --chown=1001:0 --from=builder /opt/app-root/src/apps/api/dist ./dist
# Copy prisma migrations, schema and configuration (for migrations service or runner)
COPY --chown=1001:0 --from=builder /opt/app-root/src/apps/api/prisma ./prisma
COPY --chmod=0444 --from=builder /opt/app-root/src/apps/api/prisma.config.ts ./prisma.config.ts
COPY --chmod=0444 --from=builder /opt/app-root/src/apps/api/scripts/deploy-migrate.mjs ./monet-deploy-migrate.mjs
COPY --chmod=0444 --from=builder /opt/app-root/src/apps/api/package.json ./package.json

# Copy prisma CLI files from builder stage so migration container can run it offline
COPY --from=builder /opt/app-root/src/node_modules/prisma ./node_modules/prisma

EXPOSE 18481

ENV NODE_ENV=production
CMD ["node", "dist/main.js"]
