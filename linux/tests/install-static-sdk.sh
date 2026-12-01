#!/usr/bin/env bash
# Installs Swift's static Linux SDK (musl) matching the installed toolchain, for fully static hangtimed builds.
set -euo pipefail
V=$(swift --version 2>&1 | sed -nE 's/.*Swift version ([0-9]+\.[0-9]+(\.[0-9]+)?).*/\1/p' | head -1)
[[ -n "$V" ]] || { echo "Couldn't read the Swift version" >&2; exit 1; }
if swift sdk list 2>/dev/null | grep -qi static-linux; then
  echo "Static Linux SDK already installed"
  exit 0
fi
TMP=$(mktemp -d)
for BUNDLE in 0.1.0 0.0.1; do
  URL="https://download.swift.org/swift-${V}-release/static-sdk/swift-${V}-RELEASE/swift-${V}-RELEASE_static-linux-${BUNDLE}.artifactbundle.tar.gz"
  if curl -fsSL --retry 3 "$URL" -o "$TMP/sdk.tar.gz"; then
    swift sdk install "$TMP/sdk.tar.gz"
    swift sdk list
    exit 0
  fi
done
echo "No static Linux SDK found for Swift $V" >&2
exit 1
