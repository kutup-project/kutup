# The backup gate's stack (scripts/test-chat-backup-integration.sh): its
# settings, `compose`, bringing it up and the environment the live tests read.
# Sourced by that gate and by scripts/test-live.sh, so both test against the
# same server.
# shellcheck shell=bash

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
project="${KUTUP_BACKUP_PROJECT:-kutup-chat-backup-test}"
port="${KUTUP_BACKUP_TEST_PORT:-39083}"
db_port="${KUTUP_BACKUP_DB_PORT:-39084}"
s3_port="${KUTUP_BACKUP_S3_PORT:-39085}"
test_admin_username="backupadmin"
test_admin_password="BackupIntegrationAdmin123!"
# username:password (the password may hold colons).
export ADMIN_ACCOUNT="$test_admin_username:$test_admin_password"
# The live tests sign in many times a minute. This stack runs as production
# (RATE_LIMITS_RELAXED is for APP_ENV=test only), so the limits it meets are raised
# one by one.
export RATE_LIMIT_LOGIN_PER_MIN=1000
export RATE_LIMIT_PREFLIGHT_PER_MIN=1000
export RATE_LIMIT_REGISTER_PER_HOUR=1000
# Recovery grants and preflights, from several tests in an hour.
export RATE_LIMIT_RECOVERY_PER_HOUR=500
# The live tests register their own accounts.
export REGISTRATION_MODE=on
# The device tests register more than 20 devices on one account in a minute.
export RATE_LIMIT_DEVICE_REGISTRATIONS_PER_MIN=1000
# The admin API (120 a minute per address by default): the live tests set
# limits, entitlements and settings from one address, and with sign-ins fast
# (dryoc optimized in test builds) they make more than 120 such calls a minute.
export RATE_LIMIT_ADMIN_PER_MIN=1000
# Every test asks from one address: the alias tests' lookups and the rename
# tests' fell into one minute on a fast runner.
export RATE_LIMIT_USER_LOOKUP_PER_MIN=1000
# Held names freed within seconds of their date, for the renames test.
export NAME_SWEEP_SECONDS=2
export POSTGRES_DB="kutup_backup_test"
export POSTGRES_USER="kutup_backup_test"
export POSTGRES_PASSWORD="BackupIntegrationDatabase123!"
export JWT_SECRET="backup-integration-jwt-secret-at-least-32-bytes"
export OPAQUE_SETUP_KEYS="1:0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dE="
# A production server must know where its web apps live; this test only
# talks to the API, so any domain will do.
export KUTUP_BASE_DOMAIN="${KUTUP_BASE_DOMAIN:-backup.test}"
# Mail aliases (docs/plans/mail-aliases.md) live on a domain of their own.
export MAIL_ALIAS_DOMAIN="${MAIL_ALIAS_DOMAIN:-relay.$KUTUP_BASE_DOMAIN}"
# Sends go at once: undo send has its own tests in the mail gate.
export MAIL_DEFAULT_DELAY_SEND_SECONDS=0

# shellcheck source=scripts/lib/images.sh
. "$root_dir/scripts/lib/images.sh"
mapfile -t image_files < <(kutup_image_files "$root_dir")

compose() {
  docker compose \
    --project-name "$project" \
    --file "$root_dir/docker-compose.yml" \
    --file "$root_dir/tests/chat-backup/compose.yml" \
    "${image_files[@]}" \
    "$@"
}

live_server_url="http://127.0.0.1:$port"

# Whether the stack answers now.
live_stack_healthy() {
  curl --fail --silent --max-time 3 "$live_server_url/api/health" >/dev/null 2>&1
}

# Builds what changed (or pulls the prebuilt images, scripts/lib/images.sh)
# and starts the stack; `fresh` wipes it first.
live_stack_up() {
  if [[ "${1:-}" == fresh ]]; then
    compose down --volumes --remove-orphans
  fi
  compose up --detach --build --wait \
    postgres seaweedfs-master seaweedfs-volume seaweedfs-filer seaweedfs-s3 seaweedfs-init backend
  curl --fail --silent --show-error --retry 30 --retry-delay 1 \
    --retry-connrefused --retry-all-errors \
    "$live_server_url/api/health" >/dev/null
  # Deleted blobs normally wait two days before they leave the store
  # (docs/self-hosting.md, "Backups"); the purge checks need them gone
  # within seconds.
  compose exec -T postgres psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    --quiet -v ON_ERROR_STOP=1 --command "INSERT INTO site_settings (key, value) VALUES
      ('server.storage.deleted_blob_retention_seconds', '0'), ('server.storage.deleted_blob_sweep_seconds', '1')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value" >/dev/null
}

# Everything a live test may read, for scripts/test-live.sh (the gate names
# each test's own).
live_test_env() {
  export KUTUP_LIVE_SERVER="$live_server_url"
  export KUTUP_LIVE_ADMIN="$test_admin_username:$test_admin_password"
  export KUTUP_LIVE_DATABASE_URL="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:$db_port/$POSTGRES_DB"
  export KUTUP_LIVE_S3_ENDPOINT="http://127.0.0.1:$s3_port"
  export KUTUP_LIVE_S3_ACCESS_KEY="${S3_ACCESS_KEY:-kutup}"
  export KUTUP_LIVE_S3_SECRET_KEY="${S3_SECRET_KEY:-kutup_dev_s3_secret}"
  export KUTUP_LIVE_S3_BUCKET="${S3_BUCKET:-kutup-files}"
  export KUTUP_DRIVE_URL="https://drive.$KUTUP_BASE_DOMAIN"
}
