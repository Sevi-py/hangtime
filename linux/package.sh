#!/usr/bin/env bash
# Builds hangtimed and assembles the GNOME Shell extension around it, as a zip and/or distro packages.
#
#   linux/package.sh                          → dist/linux/hangtime-gnome-<arch>.zip
#   linux/package.sh --formats all            → also .deb, .rpm and an Arch package (see below)
#   linux/package.sh --stage <dir>            → just the extension directory (used by install.sh)
#
# Options:
#   --binary <path>     use this hangtimed instead of building one
#   --static            require Swift's static Linux SDK (a fully static binary that runs on any distro)
#   --formats <list>    comma-separated: zip, deb, rpm, archlinux, or all (default: zip)
#   --out <dir>         where to put them (default: dist/linux)
#
# Release file names have no version, so https://github.com/Sevi-py/hangtime/releases/latest/download/<name>
# always points at the newest one:
#   hangtime-gnome-x86_64.zip            hangtime-gnome-aarch64.zip            (any distro, per-user install)
#   hangtime-gnome_amd64.deb             hangtime-gnome_arm64.deb              (Ubuntu, Debian, …)
#   hangtime-gnome.x86_64.rpm            hangtime-gnome.aarch64.rpm            (Fedora, RHEL, openSUSE, …)
#   hangtime-gnome-x86_64.pkg.tar.zst    hangtime-gnome-aarch64.pkg.tar.zst    (Arch, Manjaro, EndeavourOS)
#
# With the static Linux SDK installed (`swift sdk list` shows it), hangtimed is linked fully statically against
# musl. Otherwise it's built against this system's glibc with the Swift runtime linked in. Distro packages are
# built with nFPM (https://nfpm.goreleaser.com); it's downloaded to .build/tools if it isn't on PATH.
set -euo pipefail
shopt -s inherit_errexit   # also stop on errors inside $(…)
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

UUID=hangtime@sevi-py.github.io
VERSION=$(sed -nE 's/^ *MARKETING_VERSION: "([^"]+)".*/\1/p' project.yml | head -1)
ARCH=$(uname -m)
NFPM_VERSION=2.49.0
STAGE=""
BINARY=""
REQUIRE_STATIC=0
FORMATS=zip
OUT="$ROOT/dist/linux"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --stage) STAGE="$2"; shift 2 ;;
    --binary) BINARY="$2"; shift 2 ;;
    --static) REQUIRE_STATIC=1; shift ;;
    --formats) FORMATS="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ "$FORMATS" == all ]] && FORMATS=zip,deb,rpm,archlinux
for f in ${FORMATS//,/ }; do
  case "$f" in zip|deb|rpm|archlinux) ;; *) echo "Unknown format: $f" >&2; exit 2 ;; esac
done

case "$ARCH" in
  x86_64) DEB_ARCH=amd64; NFPM_ARCH=amd64 ;;
  aarch64|arm64) ARCH=aarch64; DEB_ARCH=arm64; NFPM_ARCH=arm64 ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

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

STAGE_ONLY=1
TMP=""
if [[ -z "$STAGE" ]]; then
  STAGE_ONLY=0
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  STAGE="$TMP/$UUID"
fi

rm -rf "$STAGE"
mkdir -p "$STAGE/bin"
cp -R linux/gnome-extension/. "$STAGE/"
rm -f "$STAGE/schemas/gschemas.compiled"
install -m 755 "$BINARY" "$STAGE/bin/hangtimed"
command -v strip >/dev/null && strip "$STAGE/bin/hangtimed" 2>/dev/null || true
sed -i.bak -E "s/\"version-name\": \"[^\"]*\"/\"version-name\": \"${VERSION}\"/" "$STAGE/metadata.json"
rm -f "$STAGE/metadata.json.bak"
# Compiled schemas ship inside the extension (gnome-extensions and system packages use them as they are).
if command -v glib-compile-schemas >/dev/null; then
  glib-compile-schemas --strict "$STAGE/schemas"
elif [[ $STAGE_ONLY == 0 ]]; then
  echo "glib-compile-schemas is needed to package the extension (libglib2.0-bin / glib2)." >&2
  exit 1
fi

if [[ $STAGE_ONLY == 1 ]]; then
  echo "Staged in $STAGE"
  exit 0
fi

nfpm_bin() {
  if command -v nfpm >/dev/null; then command -v nfpm; return; fi
  local dir="$ROOT/.build/tools/nfpm-$NFPM_VERSION" goarch
  if [[ ! -x "$dir/nfpm" ]]; then
    case "$ARCH" in x86_64) goarch=x86_64 ;; aarch64) goarch=arm64 ;; esac
    local base="https://github.com/goreleaser/nfpm/releases/download/v$NFPM_VERSION"
    local tarball="nfpm_${NFPM_VERSION}_Linux_${goarch}.tar.gz"
    echo "Downloading nFPM $NFPM_VERSION…" >&2
    mkdir -p "$dir"
    curl -fsSL --retry 5 --retry-all-errors "$base/$tarball" -o "$dir/$tarball"
    curl -fsSL --retry 5 --retry-all-errors "$base/checksums.txt" -o "$dir/checksums.txt"
    (cd "$dir" && grep " $tarball\$" checksums.txt | sha256sum -c --quiet) >&2
    tar -xzf "$dir/$tarball" -C "$dir" nfpm
    rm -f "$dir/$tarball"
  fi
  echo "$dir/nfpm"
}

mkdir -p "$OUT"
for f in ${FORMATS//,/ }; do
  case "$f" in
    zip) file="$OUT/hangtime-gnome-${ARCH}.zip" ;;
    deb) file="$OUT/hangtime-gnome_${DEB_ARCH}.deb" ;;
    rpm) file="$OUT/hangtime-gnome.${ARCH}.rpm" ;;
    archlinux) file="$OUT/hangtime-gnome-${ARCH}.pkg.tar.zst" ;;
  esac
  rm -f "$file"
  if [[ "$f" == zip ]]; then
    (cd "$STAGE" && zip -qr "$file" .)
  else
    # nFPM expands variables in version and arch, but not in file paths.
    sed "s#\${STAGE}#$STAGE#g" linux/packaging/nfpm.yaml > "$TMP/nfpm.yaml"
    VERSION="$VERSION" NFPM_ARCH="$NFPM_ARCH" \
      "$(nfpm_bin)" package --config "$TMP/nfpm.yaml" --packager "$f" --target "$file" >/dev/null
  fi
  echo "$file"
done
