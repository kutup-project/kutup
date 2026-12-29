#!/usr/bin/env bash
#
# Shared folders with folders in them, through the kutup CLI alone, as two
# people use it (docs/plans/drive-shared-subfolders.md): one shares a folder,
# the other lists, downloads and syncs what is below it; folders made or
# moved later open too; a folder waiting for its new key is never taken for a
# deleted one; and a removed person keeps nothing.
#
# Env: KUTUP_SERVER (required), KUTUP_PASSWORD (default: a random one),
#      KUTUP_PSQL (a command that runs SQL from its stdin against the server's
#      database; without it the closed-folder check is skipped).
set -euo pipefail
: "${KUTUP_SERVER:?set KUTUP_SERVER}"
export KUTUP_PASSWORD="${KUTUP_PASSWORD:-Shared-folders-$RANDOM$RANDOM!}"

cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export XDG_DATA_HOME="$TMP/data"

echo "==> building kutup-cli…"
cargo build -q -p kutup-cli
BIN="${CARGO_TARGET_DIR:-target}/debug/kutup"
tag="$(date +%s | tail -c 7)$RANDOM"
owner() { "$BIN" --profile owner "$@"; }
guest() { "$BIN" --profile guest "$@"; }
pass() { printf '  \033[32mok\033[0m  %s\n' "$1"; }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$1"; exit 1; }
id() { jq -r .id; }
sees() { guest --json ls ${2:+"$2"} | jq -e --arg id "$1" 'any(.[]; .id == $id)' >/dev/null; }

owner register --server "$KUTUP_SERVER" --username "shown$tag" >/dev/null
owner login --server "$KUTUP_SERVER" --username "shown$tag" >/dev/null
guest register --server "$KUTUP_SERVER" --username "guest$tag" >/dev/null
guest login --server "$KUTUP_SERVER" --username "guest$tag" >/dev/null
GUEST="$(guest --json whoami | jq -r .address)"
[ -n "$GUEST" ] && [ "$GUEST" != null ] || fail "whoami names no address"
pass "two accounts"

# above / shared / sub / deep, and one beside it.
ABOVE="$(owner --json mkdir above | id)"
SHARED="$(owner --json mkdir --parent "$ABOVE" shared | id)"
SUB="$(owner --json mkdir --parent "$SHARED" sub | id)"
DEEP="$(owner --json mkdir --parent "$SUB" deep | id)"
BESIDE="$(owner --json mkdir --parent "$ABOVE" beside | id)"
echo "deep words" > "$TMP/deep.txt"
owner upload "$TMP/deep.txt" "$DEEP" >/dev/null
owner share folder "$SHARED" "$GUEST" >/dev/null
# An invitation until the guest says yes (docs/plans/drive-invitations.md).
sees "$SHARED" && fail "a folder is listed before it was accepted"
guest --json share invitations | jq -e --arg id "$SHARED" 'length == 1 and .[0].itemId == $id and .[0].name == "shared" and .[0].what == "folder"' >/dev/null || fail "the invitation is not listed by name"
guest share decline "$SHARED" --yes >/dev/null
[ "$(guest --json share invitations | jq length)" = 0 ] || fail "a declined invitation still waits"
owner share folder "$SHARED" "$GUEST" >/dev/null
guest share accept "$SHARED" >/dev/null
sees "$SHARED" || fail "an accepted folder is not listed"
guest share leave "$SHARED" --yes >/dev/null
sees "$SHARED" && fail "a folder left is still listed"
owner share folder "$SHARED" "$GUEST" >/dev/null
guest share accept "$SHARED" >/dev/null
pass "declined, accepted, left and accepted again"
pass "shared a folder with folders in it"

sees "$SHARED" || fail "a shared folder inside an unseen one is not in ls"
sees "$SUB" "$SHARED" || fail "the subfolder is not listed"
sees "$DEEP" "$SUB" || fail "the folder below it is not listed"
sees "$BESIDE" && fail "a folder beside the shared one is listed"
guest --json ls "$SUB" | jq -e 'any(.[]; .name == "deep")' >/dev/null || fail "its name did not open"
guest ls --tree | grep -q '^    📁  deep' || fail "ls --tree does not show the tree"
FILE="$(guest --json ls "$DEEP" | jq -r '.[] | select(.type=="file") | .id')"
guest download "$FILE" "$TMP/got.txt" >/dev/null
cmp -s "$TMP/deep.txt" "$TMP/got.txt" || fail "the file below did not download"
pass "the other person lists and downloads what is below"

mkdir -p "$TMP/guest"
guest sync "$TMP/guest" "$SHARED" --delete >/dev/null 2>&1 || fail "sync of a shared folder"
cmp -s "$TMP/deep.txt" "$TMP/guest/sub/deep/deep.txt" || fail "sync left out the subfolders"
pass "sync brings the whole tree"

# Made later, by sync and by a move.
mkdir -p "$TMP/owner"
owner sync "$TMP/owner" "$SHARED" >/dev/null 2>&1
mkdir -p "$TMP/owner/later" && echo later > "$TMP/owner/later/l.txt"
owner sync "$TMP/owner" "$SHARED" >/dev/null 2>&1
owner mv --folder "$BESIDE" --to "$SHARED" >/dev/null
guest sync "$TMP/guest" "$SHARED" --delete >/dev/null 2>&1
[ -f "$TMP/guest/later/l.txt" ] || fail "a folder the owner's sync made is not open to them"
[ -d "$TMP/guest/beside" ] || fail "a folder moved in is not open to them"
pass "folders made or moved in later open too"

# Someone else loses a share of `sub`: `deep` gets a new key, `sub` too, and
# this person keeps theirs, with nothing deleted on the way.
"$BIN" --profile third register --server "$KUTUP_SERVER" --username "third$tag" >/dev/null
THIRD="third$tag@${GUEST#*@}"
owner share folder "$SUB" "$THIRD" >/dev/null
owner share remove "$SUB" "$THIRD" --yes >/dev/null
guest sync "$TMP/guest" "$SHARED" --delete >"$TMP/sync.log" 2>&1 || { cat "$TMP/sync.log"; fail "sync after a re-key"; }
cmp -s "$TMP/deep.txt" "$TMP/guest/sub/deep/deep.txt" || fail "a re-key deleted synced files"
echo more > "$TMP/more.txt"
owner upload "$TMP/more.txt" "$DEEP" >/dev/null || fail "a re-keyed folder takes nothing new"
guest sync "$TMP/guest" "$SHARED" --delete >/dev/null 2>&1
[ -f "$TMP/guest/sub/deep/more.txt" ] || fail "what is written under the new key is not open to them"
pass "removing someone else re-keys below and loses nothing"

# Closed for now: the owner's key copy is gone and they are not here to write
# another. Nothing below is deleted, here or there, and it opens again.
if [ -n "${KUTUP_PSQL:-}" ]; then
  echo "UPDATE drive_collections SET parent_key_envelope = NULL, parent_key_epoch = NULL WHERE id = '$SUB'" | $KUTUP_PSQL >/dev/null
  guest sync "$TMP/guest" "$SHARED" --delete >"$TMP/sync.log" 2>&1 || true
  cmp -s "$TMP/deep.txt" "$TMP/guest/sub/deep/deep.txt" || fail "a closed folder's files were deleted"
  grep -q "$SUB" "$TMP/sync.log" || fail "sync did not say which folder is closed"
  owner ls >/dev/null
  echo again > "$TMP/again.txt"
  owner upload "$TMP/again.txt" "$DEEP" >/dev/null
  guest sync "$TMP/guest" "$SHARED" --delete >/dev/null 2>&1
  [ -f "$TMP/guest/sub/deep/again.txt" ] || fail "it did not open again"
  pass "a folder closed for now is left alone, and opens again"
fi

# Moved out, then removed.
owner mv --folder "$BESIDE" --to "$ABOVE" >/dev/null
sees "$BESIDE" "$SHARED" && fail "a folder moved out is still listed"
owner share remove "$SHARED" "$GUEST" --yes >/dev/null
[ "$(guest --json ls | jq length)" = 0 ] || fail "a removed person still sees folders"
guest ls "$DEEP" | grep -q . && fail "a removed person still lists a folder below"
if guest sync "$TMP/guest" "$SHARED" --delete >/dev/null 2>&1; then fail "a removed person still syncs"; fi
[ -f "$TMP/guest/sub/deep/deep.txt" ] || fail "losing a share deleted the local copy"
echo last > "$TMP/last.txt"
owner upload "$TMP/last.txt" "$DEEP" >/dev/null || fail "the owner's folder takes nothing after the removal"
pass "moved out, and removed: closed"

owner logout >/dev/null; guest logout >/dev/null
echo "==> all checks passed"
