#!/data/data/com.termux/files/usr/bin/env bash
# Verify install.sh produces a self-contained command that survives deleting
# the source checkout.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

mkdir -p "$tmp/repo"
cp -R "$ROOT/install.sh" "$ROOT/bin" "$ROOT/src" "$tmp/repo/"
cp -R "$ROOT/node_modules" "$tmp/repo/node_modules"
for f in package.json package-lock.json LICENSE README.md; do
  [ -f "$ROOT/$f" ] && cp "$ROOT/$f" "$tmp/repo/$f"
done

PREFIX="$tmp/prefix" HOME="$tmp/home" bash "$tmp/repo/install.sh" >/dev/null
rm -rf "$tmp/repo"

version="$(PREFIX="$tmp/prefix" HOME="$tmp/home" "$tmp/prefix/bin/freecode-tui" --version)"
if [ "$version" != "0.1.0" ]; then
  echo "install test failed: expected 0.1.0, got '$version'" >&2
  exit 1
fi
echo "install: OK"
