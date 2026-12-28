#!/usr/bin/env bash
#
# A folder with folders in it shared between two servers, through the kutup
# CLI alone (docs/plans/drive-shared-subfolders.md, slice 4): the other person
# lists the folders below, reads and adds files in them, before and after a
# re-key; and once removed reads nothing.
#
# Env: KUTUP_FEDERATION_SERVER_A, KUTUP_FEDERATION_SERVER_B (required),
#      KUTUP_PASSWORD (default: a random one).
set -euo pipefail
: "${KUTUP_FEDERATION_SERVER_A:?set KUTUP_FEDERATION_SERVER_A}"
: "${KUTUP_FEDERATION_SERVER_B:?set KUTUP_FEDERATION_SERVER_B}"
export KUTUP_PASSWORD="${KUTUP_PASSWORD:-Federated-folders-$RANDOM$RANDOM!}"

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
folder() { guest --json share folders "$SHARE" | jq -r --arg path "$1" '.[] | select(.path == $path) | .id'; }

owner register --server "$KUTUP_FEDERATION_SERVER_A" --username "fshown$tag" >/dev/null
owner login --server "$KUTUP_FEDERATION_SERVER_A" --username "fshown$tag" >/dev/null
guest register --server "$KUTUP_FEDERATION_SERVER_B" --username "fguest$tag" >/dev/null
guest login --server "$KUTUP_FEDERATION_SERVER_B" --username "fguest$tag" >/dev/null
GUEST="$(guest --json whoami | jq -r .address)"
pass "an account on each server"

SHARED="$(owner --json mkdir shared | id)"
SUB="$(owner --json mkdir --parent "$SHARED" sub | id)"
DEEP="$(owner --json mkdir --parent "$SUB" deep | id)"
BESIDE="$(owner --json mkdir beside | id)"
echo "deep words" > "$TMP/deep.txt"
owner upload "$TMP/deep.txt" "$DEEP" >/dev/null
INVITE="$(owner --json share federated "$SHARED" "$GUEST" --upload | jq -r .inviteUrl)"
guest share incoming accept "$INVITE" >/dev/null
SHARE="$(guest --json share incoming list | jq -r '.[0].id')"
pass "shared a folder with folders in it across servers"

[ "$(guest --json share folders "$SHARE" | jq -r 'map(.path) | join(" ")')" = "sub sub/deep" ] || fail "the folders below are not listed"
[ "$(folder sub/deep)" = "$DEEP" ] || fail "the folder below has another id"
FILE="$(guest --json share files "$SHARE" --folder "$DEEP" | jq -r '.[] | select(.name == "deep.txt") | .id')"
guest share download "$SHARE" "$FILE" "$TMP/got.txt" --folder "$DEEP" >/dev/null
cmp -s "$TMP/deep.txt" "$TMP/got.txt" || fail "the file below did not download"
echo "from B" > "$TMP/reply.txt"
guest share upload "$SHARE" "$TMP/reply.txt" --folder "$DEEP" >/dev/null
owner --json ls "$DEEP" | jq -e 'any(.[]; .name == "reply.txt")' >/dev/null || fail "the owner does not see what was added below"
guest share files "$SHARE" --folder "$BESIDE" >/dev/null 2>&1 && fail "a folder beside the shared one opens"
pass "the other person lists, reads and adds files below"

# Someone else loses a share of `sub`: new keys below, and the reader keeps up.
"$BIN" --profile third register --server "$KUTUP_FEDERATION_SERVER_A" --username "fthird$tag" >/dev/null
THIRD="fthird$tag@$(owner --json whoami | jq -r .address | sed 's/.*@//')"
owner share folder "$SUB" "$THIRD" >/dev/null
owner share remove "$SUB" "$THIRD" --yes >/dev/null
owner mv --folder "$BESIDE" --to "$SHARED" >/dev/null
[ "$(guest --json share folders "$SHARE" | jq -r 'map(.path) | join(" ")')" = "beside sub sub/deep" ] || fail "the folders below are not listed after a re-key and a move"
guest share download "$SHARE" "$FILE" "$TMP/again.txt" --folder "$DEEP" >/dev/null
cmp -s "$TMP/deep.txt" "$TMP/again.txt" || fail "a file from before the re-key did not open"
echo "after" > "$TMP/after.txt"
guest share upload "$SHARE" "$TMP/after.txt" --folder "$DEEP" >/dev/null || fail "a re-keyed folder takes nothing from them"
pass "a re-key below and a folder moved in later"

owner share remove "$SHARED" "$GUEST" --yes >/dev/null
guest share folders "$SHARE" >/dev/null 2>&1 && fail "a removed person still lists the folders below"
guest share files "$SHARE" --folder "$DEEP" >/dev/null 2>&1 && fail "a removed person still reads a folder below"
owner upload "$TMP/again.txt" "$DEEP" >/dev/null || fail "the owner's folder takes nothing after the removal"
pass "removed: closed"

owner logout >/dev/null; guest logout >/dev/null
echo "==> all checks passed"
