#!/usr/bin/env bash
# Every live test file (crates/kutup-server/tests/*_live.rs) is named by a
# gate script. A live test returns at once without its server or database,
# so one no gate names passes `cargo test` without running anything
# (docs/contributing.md: twelve were found so on 2026-12-08, four broken).
set -euo pipefail
cd "$(dirname "$0")/.."
missing=0
for file in crates/kutup-server/tests/*_live.rs; do
  name=$(basename "$file" .rs)
  # test-live.sh runs what it is told and names tests only as examples.
  if ! grep -qw -- "$name" $(ls scripts/*.sh | grep -v '^scripts/test-live\.sh$'); then
    echo "no gate runs $name: add it to scripts/test-chat-backup-integration.sh (or another gate)" >&2
    missing=1
  fi
done
exit "$missing"
