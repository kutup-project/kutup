#!/usr/bin/env bash
# Runs chosen live tests against the backup gate's stack, which it starts (or
# keeps) and leaves up for the next run: the development loop's check for a
# server change, in minutes. The full gate
# (scripts/test-chat-backup-integration.sh) still runs before a merge.
#
#   scripts/test-live.sh drive_blocks_live                 one test file
#   scripts/test-live.sh file_shares_live::file_share_contract   one test in it
#   scripts/test-live.sh bin::account_roots::tests::live_  the server's own live_ tests
#   scripts/test-live.sh fresh_pre_v1_migrations_live      on a new empty database
#   scripts/test-live.sh --fresh …                          start from an empty stack
#   scripts/test-live.sh --down                             stop the stack
#
# Each run builds what changed (`compose up --build`), so the server under
# test is always this tree's. The stack keeps earlier runs' accounts; the
# tests make their own, and the checks that sum over every account run only
# in the full gate. Source the lane file first, as for the gate.
set -euo pipefail

# shellcheck source=scripts/lib/live-stack.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/live-stack.sh"

fresh=""
tests=()
for arg in "$@"; do
  case "$arg" in
    --down)
      compose down --volumes --remove-orphans
      exit 0
      ;;
    --fresh) fresh=fresh ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'
      exit 0
      ;;
    -*)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
    *) tests+=("$arg") ;;
  esac
done
if (( ${#tests[@]} == 0 )); then
  echo "name a live test (scripts/test-live.sh --help)" >&2
  exit 2
fi
for test in "${tests[@]}"; do
  name="${test%%::*}"
  if [[ "$name" != bin && ! -f "$root_dir/crates/kutup-server/tests/$name.rs" ]]; then
    echo "no live test file crates/kutup-server/tests/$name.rs" >&2
    exit 2
  fi
done

live_stack_up "$fresh"
live_test_env

failed=()
for test in "${tests[@]}"; do
  name="${test%%::*}"
  filter=""
  [[ "$test" == *::* ]] && filter="${test#*::}"
  echo "== $test"
  status=0
  if [[ "$name" == bin ]]; then
    cargo test -p kutup-server --bin kutup-server "$filter" -- --nocapture --test-threads 1 || status=$?
  elif [[ "$name" == fresh_pre_v1_migrations_live ]]; then
    # Its own empty database beside the stack's, as the gate runs it.
    compose exec -T postgres psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
      -c 'DROP DATABASE IF EXISTS kutup_fresh_migrations' -c 'CREATE DATABASE kutup_fresh_migrations' >/dev/null
    KUTUP_TEST_DB="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:$db_port/kutup_fresh_migrations" \
      cargo test -p kutup-server --test "$name" -- --nocapture || status=$?
    compose exec -T postgres psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
      -c 'DROP DATABASE kutup_fresh_migrations' >/dev/null
  else
    cargo test -p kutup-server --test "$name" ${filter:+"$filter"} -- --nocapture --test-threads 1 || status=$?
  fi
  (( status == 0 )) || failed+=("$test")
done

echo
if (( ${#failed[@]} )); then
  echo "FAILED: ${failed[*]} (the stack stays up: $live_server_url; backend logs: docker compose -p $project logs backend)"
  exit 1
fi
echo "ok: ${tests[*]} (the stack stays up for the next run; --down stops it)"
