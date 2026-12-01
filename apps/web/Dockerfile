# syntax=docker/dockerfile:1
# Stage 1: Build Vue app
FROM registry.access.redhat.com/ubi9/nodejs-22:latest AS builder

USER 0
WORKDIR /opt/app-root/src

# Copy package configs
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/

# Install dependencies
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts

# Copy web files
COPY apps/web ./apps/web

# Build Vite app
ARG MONET_BUILD_SHA=""
ENV MONET_BUILD_SHA=${MONET_BUILD_SHA}
RUN npm run build -w apps/web

# Stage 2: Serve with secure, non-root Red Hat Nginx 1.24
FROM registry.access.redhat.com/ubi9/nginx-124:latest

USER 0
# Hardening: Upgrade OS packages to pull down the latest security patches.
# Passing a daily OS_PATCH_DATE from CI invalidates only this runtime patch layer (keeping Stage 1 npm/build cache warm).
ARG OS_PATCH_DATE=""
RUN : "${OS_PATCH_DATE}" && dnf upgrade -y && dnf clean all
USER 1001

# Copy built files to Nginx document root
COPY --chown=1001:0 --from=builder /opt/app-root/src/apps/web/dist /opt/app-root/src

# SPA history-mode fallback, included by the default server block
COPY --chmod=0444 apps/web/nginx-spa.conf /opt/app-root/etc/nginx.default.d/spa.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
