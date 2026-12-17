#!/usr/bin/env bash
# Copy the web app (repo root) into the Android assets folder so the APK
# bundles exactly the tested PWA. Run after any web change:
#   bash android/scripts/sync-assets.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_DIR="$(dirname "$SCRIPT_DIR")"
ROOT_DIR="$(dirname "$ANDROID_DIR")"
ASSETS="$ANDROID_DIR/app/src/main/assets"

rm -rf "$ASSETS"
mkdir -p "$ASSETS/css" "$ASSETS/js" "$ASSETS/icons"

cp "$ROOT_DIR/index.html" "$ASSETS/"
cp "$ROOT_DIR/manifest.webmanifest" "$ASSETS/"
cp "$ROOT_DIR/css/style.css" "$ASSETS/css/"
cp "$ROOT_DIR/js/calc.js" "$ROOT_DIR/js/db.js" "$ROOT_DIR/js/i18n.js" "$ROOT_DIR/js/app.js" "$ROOT_DIR/js/platform.js" "$ROOT_DIR/js/api.js" "$ASSETS/js/"
cp "$ROOT_DIR/icons/icon.svg" "$ASSETS/icons/"
# sw.js is intentionally not bundled: inside Android the assets are already
# offline, and the web code skips service-worker registration there.

echo "Assets synced to $ASSETS:"
find "$ASSETS" -type f | sort
