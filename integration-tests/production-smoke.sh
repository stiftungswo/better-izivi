#!/bin/bash
#
# Boots the production image the way it is deployed (RAILS_ENV=production,
# eager loading, production gems) against throwaway databases, and checks that
#   1. the API answers requests that go through routing and the database,
#   2. a real Sidekiq worker processes a job enqueued by the app, and
#   3. the sidekiq-cron schedule is loaded.
# None of that is reachable from RSpec or the Jest suite, which both run
# against the development image. Everything it creates is removed on exit.
#
# Usage: integration-tests/production-smoke.sh [image]
#   Builds api/prod.Dockerfile first unless an existing image is given.

set -euo pipefail

cd "$(dirname "$0")/.."

PREFIX="izivi-smoke-$$"
IMAGE="${1:-}"
SHA="smoke-test-$$"

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    for name in api worker; do
      echo "--- $name logs"
      docker logs --tail 50 "$PREFIX-$name" 2>&1 || true
    done
  fi
  docker rm -fv "$PREFIX-api" "$PREFIX-worker" "$PREFIX-db" "$PREFIX-valkey" >/dev/null 2>&1 || true
  docker network rm "$PREFIX" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

retry() {
  for _ in $(seq 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "Timed out waiting for: $*" >&2
  return 1
}

if [ -z "$IMAGE" ]; then
  IMAGE="izivi-api-smoke"
  docker build -f api/prod.Dockerfile -t "$IMAGE" api
fi

docker network create "$PREFIX" >/dev/null
docker run -d --name "$PREFIX-db" --network "$PREFIX" -e MYSQL_ALLOW_EMPTY_PASSWORD=yes mariadb:11.4.12 >/dev/null
docker run -d --name "$PREFIX-valkey" --network "$PREFIX" valkey/valkey:8.1-alpine >/dev/null

ENVIRONMENT=(
  -e SECRET_KEY_BASE=smoke-test
  -e DEVISE_SECRET_KEY=smoke-test
  -e DEVISE_JWT_SECRET_KEY=smoke-test
  -e DATABASE_HOST="$PREFIX-db"
  -e DATABASE_NAME=izivi_smoke
  -e DATABASE_USERNAME=root
  -e DATABASE_PASSWORD=
  -e REDIS_URL="redis://$PREFIX-valkey:6379/0"
  -e FRONTEND_URL=http://smoke.example.com
  -e MAIL_SENDER=smoke@example.com
  -e RAILS_LOG_TO_STDOUT=1
  -e GIT_SHA="$SHA"
)

retry docker exec "$PREFIX-db" mariadb -h 127.0.0.1 -uroot -e 'SELECT 1'
docker run --rm --network "$PREFIX" "${ENVIRONMENT[@]}" "$IMAGE" bin/rails db:create db:schema:load

docker run -d --name "$PREFIX-api" --network "$PREFIX" -p 127.0.0.1::3000 "${ENVIRONMENT[@]}" "$IMAGE" >/dev/null
docker run -d --name "$PREFIX-worker" --network "$PREFIX" "${ENVIRONMENT[@]}" "$IMAGE" \
  bundle exec sidekiq -C config/sidekiq.yml >/dev/null

URL="http://$(docker port "$PREFIX-api" 3000/tcp | head -n 1)"
retry curl -fsS "$URL/version"
curl -fsS "$URL/version" | grep -q "$SHA"
curl -fsS "$URL/v1/regional_centers" | grep -qx '\[\]'
echo "OK: production image boots and serves requests"

# The schema is empty, so the job finds no services and sends no mail.
docker exec "$PREFIX-api" bin/rails runner '
  require "sidekiq/api"
  SendFeedbackRemindersJob.perform_later
  60.times do
    break if Sidekiq::Stats.new.processed.positive?
    sleep 1
  end
  stats = Sidekiq::Stats.new
  abort "Job was not processed" unless stats.processed.positive?
  abort "Job failed" unless stats.failed.zero?
  abort "Cron schedule is not loaded" unless Sidekiq::Cron::Job.find("send_feedback_reminders")
'
echo "OK: the worker processes jobs and has loaded the cron schedule"
