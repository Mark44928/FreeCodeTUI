#!/data/data/com.termux/files/usr/bin/env bash
# Install FreeCode TUI: copy the app into a self-contained directory and put a
# `freecode-tui` launcher on PATH. The checkout can be moved or deleted after.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found — install it first: pkg install nodejs" >&2
  exit 1
fi

if [ ! -d "$REPO/node_modules/@earendil-works/pi-tui" ] || [ ! -d "$REPO/node_modules/highlight.js" ]; then
  echo "Installing dependencies…"
  ( cd "$REPO" && npm install --omit=dev --no-audit --no-fund )
fi

PREFIX_ROOT="${PREFIX:-$HOME/.local}"
BIN="$PREFIX_ROOT/bin"
APP_DIR="$PREFIX_ROOT/lib/freecode-tui"
mkdir -p "$BIN" "$(dirname "$APP_DIR")"

STAGE="${APP_DIR}.new.$$"
OLD="${APP_DIR}.old.$$"
trap 'rm -rf "$STAGE"' EXIT
rm -rf "$STAGE" "$OLD"
mkdir -p "$STAGE"
cp -R "$REPO/src" "$STAGE/src"
cp -R "$REPO/bin" "$STAGE/bin"
cp -R "$REPO/node_modules" "$STAGE/node_modules"
for f in package.json package-lock.json LICENSE README.md; do
  [ -f "$REPO/$f" ] && cp "$REPO/$f" "$STAGE/$f"
done
# Swap atomically enough to keep a working install if the move fails: the old
# tree is only removed after the new one is in place.
if [ -d "$APP_DIR" ]; then
  mv "$APP_DIR" "$OLD"
fi
if ! mv "$STAGE" "$APP_DIR"; then
  if [ -d "$OLD" ]; then
    mv "$OLD" "$APP_DIR"
  fi
  echo "error: could not install to $APP_DIR" >&2
  exit 1
fi
rm -rf "$OLD"
trap - EXIT

DEST="$BIN/freecode-tui"
cat > "$DEST" <<EOF
#!/data/data/com.termux/files/usr/bin/env bash
exec node "$APP_DIR/src/index.js" "\$@"
EOF
chmod +x "$DEST"

echo "Installed: $DEST"
echo "App: $APP_DIR"
echo "Run: freecode-tui"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "note: $BIN is not on PATH — add it to use the plain command." ;;
esac
