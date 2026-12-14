#!/usr/bin/env bash
# install.sh <deb dir> <apt flags> <package>...
#
# Installs Debian packages from the .deb files kept in <deb dir> (restored by
# actions/cache, keyed on the runner image and the package list), without
# reaching an apt mirror. When nothing is kept yet, or installing from the
# kept files fails, it installs from the mirror as before and keeps the
# files it downloaded for the next run. A slow mirror cost CI jobs 18 and 39
# minutes on 2026-12-08 (.github/actions/apt-cached/action.yml).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

dir=$1
flags=$2
shift 2
if (( $# == 0 )); then
  echo "apt-cached: no packages named" >&2
  exit 2
fi

installed() {
  local package status
  for package in "$@"; do
    status=$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || true)
    [[ "$status" == installed ]] || return 1
  done
}

if installed "$@"; then
  echo "apt-cached: already installed: $*"
  exit 0
fi

shopt -s nullglob
debs=("$dir"/*.deb)
if (( ${#debs[@]} )); then
  if sudo dpkg -i "${debs[@]}" >/tmp/apt-cached-dpkg.log 2>&1 && installed "$@"; then
    echo "apt-cached: installed ${#debs[@]} kept packages without the mirror"
    exit 0
  fi
  echo "apt-cached: the kept packages did not install; using the mirror" >&2
  tail -5 /tmp/apt-cached-dpkg.log >&2 || true
fi

archives=/var/cache/apt-cached
sudo mkdir -p "$archives/partial"
sudo apt-get update
# shellcheck disable=SC2086 # the flags are words
sudo apt-get install -y $flags \
  -o APT::Keep-Downloaded-Packages=true -o Dir::Cache::archives="$archives" "$@"
installed "$@"
mkdir -p "$dir"
rm -f "$dir"/*.deb
cp "$archives"/*.deb "$dir"/ 2>/dev/null || true
kept=("$dir"/*.deb)
echo "apt-cached: installed from the mirror; kept ${#kept[@]} packages for the next run"
