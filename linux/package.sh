#!/usr/bin/env bash
# Builds hangtimed and assembles the GNOME Shell extension around it.
#
#   linux/package.sh                    → dist/hangtime-gnome-<version>-<arch>.zip
#   linux/package.sh --stage <dir>      → just the extension directory (used by install.sh)
#
# Options:
#   --binary <path>   use this hangtimed instead of building one
#   --static          require Swift's static Linux SDK (a fully static binary that runs on any distro)
#
# With the static Linux SDK installed (`swift sdk list` shows it), hangtimed is linked fully statically against
# musl. Otherwise it's built against this system's glibc with the Swift runtime linked in.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

UUID=hangtime@sevi-py.github.io
VERSION=$(sed -nE 's/^ *MARKETING_VERSION: "([^"]+)".*/\1/p' project.yml | head -1)
ARCH=$(uname -m)
STAGE=""
BINARY=""
REQUIRE_STATIC=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stage) STAGE="$2"; shift 2 ;;
    --binary) BINARY="$2"; shift 2 ;;
    --static) REQUIRE_STATIC=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$BINARY" ]]; then
  if ! command -v swift >/dev/null; then
    echo "Swift isn't installed. Install it with swiftly (https://www.swift.org/install/linux/)," >&2
    echo "or pass --binary with a prebuilt hangtimed from a release." >&2
    exit 1
  fi
  if swift sdk list 2>/dev/null | grep -qiE 'static-linux|swift-linux-musl'; then
    echo "Building hangtimed (static, ${ARCH}-swift-linux-musl)…"
    swift build -c release --product hangtimed --swift-sdk "${ARCH}-swift-linux-musl"
    BINARY="$(swift build -c release --product hangtimed --swift-sdk "${ARCH}-swift-linux-musl" --show-bin-path)/hangtimed"
  else
    if [[ $REQUIRE_STATIC == 1 ]]; then
      echo "--static needs Swift's static Linux SDK: https://www.swift.org/documentation/articles/static-linux-getting-started.html" >&2
      exit 1
    fi
    echo "Building hangtimed (glibc, Swift runtime linked in)…"
    swift build -c release --product hangtimed --static-swift-stdlib
    BINARY="$(swift build -c release --product hangtimed --show-bin-path)/hangtimed"
  fi
fi
[[ -x "$BINARY" ]] || { echo "No hangtimed at $BINARY" >&2; exit 1; }

ZIP=""
if [[ -z "$STAGE" ]]; then
  STAGE="$(mktemp -d)/$UUID"
  mkdir -p dist
  ZIP="$ROOT/dist/hangtime-gnome-${VERSION}-${ARCH}.zip"
fi

rm -rf "$STAGE"
mkdir -p "$STAGE/bin"
cp -R linux/gnome-extension/. "$STAGE/"
rm -f "$STAGE/schemas/gschemas.compiled"
install -m 755 "$BINARY" "$STAGE/bin/hangtimed"
command -v strip >/dev/null && strip "$STAGE/bin/hangtimed" 2>/dev/null || true
sed -i.bak -E "s/\"version-name\": \"[^\"]*\"/\"version-name\": \"${VERSION}\"/" "$STAGE/metadata.json"
rm -f "$STAGE/metadata.json.bak"
if command -v glib-compile-schemas >/dev/null; then
  glib-compile-schemas --strict "$STAGE/schemas"
fi

if [[ -n "$ZIP" ]]; then
  rm -f "$ZIP"
  (cd "$STAGE" && zip -qr "$ZIP" .)
  echo "$ZIP"
else
  echo "Staged in $STAGE"
fi
