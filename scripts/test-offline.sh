#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

postgres_container=${1:?PostgreSQL container ID required}
redis_container=${2:?Redis container ID required}
network=$(docker network create --internal "monet-offline-$$")
cleanup() {
  docker network disconnect "$network" "$postgres_container" >/dev/null 2>&1 || true
  docker network disconnect "$network" "$redis_container" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null
}
trap cleanup EXIT

docker network connect --alias postgres "$network" "$postgres_container"
docker network connect --alias redis "$network" "$redis_container"

test_user="$(id -u):$(id -g)"
if [[ "$(docker info --format '{{join .SecurityOptions " "}}')" == *rootless* ]]; then
  # The rootless daemon maps container UID 0 to the host workspace owner.
  test_user=0:0
fi
docker run --rm --init --network "$network" \
  --user "$test_user" --env HOME=/tmp \
  --env NODE_ENV=test --env COOKIE_SECURE=false --env MONET_OFFLINE_CHECK=true \
  --env MIGRATE_DATABASE_URL --env DATABASE_URL --env REDIS_URL --env JWT_SECRET \
  --mount "type=bind,src=$PWD,dst=/workspace,readonly" --workdir /workspace/apps/api \
  --entrypoint node registry.access.redhat.com/ubi9/nodejs-22:latest \
  ../../node_modules/vitest/vitest.mjs run --config ./vitest.config.e2e.ts \
  --configLoader runner --no-cache --no-fsModuleCache
