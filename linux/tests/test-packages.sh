#!/usr/bin/env bash
# Installs a Hangtime package the way the install guide tells users to (with the distro's package manager,
# dependencies included), checks it, and removes it again. Runs as root inside a distro container:
#
#   podman run --rm -v "$PWD:/src:ro" ubuntu:24.04 /src/linux/tests/test-packages.sh /src/dist/linux
#
# The distro is detected from /etc/os-release; the package for this machine's architecture is picked from <dir>.
set -euo pipefail
DIR="${1:?usage: test-packages.sh <dir with the packages>}"
UUID=hangtime@sevi-py.github.io
EXT=/usr/share/gnome-shell/extensions/$UUID
ARCH=$(uname -m)
. /etc/os-release
echo "== $PRETTY_NAME ($ARCH)"

case " $ID ${ID_LIKE:-} " in
  *" debian "*|*" ubuntu "*)
    PKG="$DIR/hangtime-gnome_$(dpkg --print-architecture).deb"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    cp "$PKG" /tmp/ && apt-get install -y -qq "/tmp/$(basename "$PKG")" >/tmp/install.log
    remove() { apt-get remove -y -qq hangtime-gnome >/dev/null; }
    ;;
  *" fedora "*|*" rhel "*|*" centos "*)
    PKG="$DIR/hangtime-gnome.$ARCH.rpm"
    dnf install -y -q "$PKG" >/tmp/install.log 2>&1   # dnf5 prints scriptlet output to stderr
    remove() { dnf remove -y -q hangtime-gnome >/dev/null; }
    ;;
  *" suse "*|*" opensuse "*)
    PKG="$DIR/hangtime-gnome.$ARCH.rpm"
    zypper --non-interactive install --allow-unsigned-rpm "$PKG" >/tmp/install.log
    remove() { zypper --non-interactive --quiet remove hangtime-gnome >/dev/null; }
    ;;
  *" arch "*)
    PKG="$DIR/hangtime-gnome-$ARCH.pkg.tar.zst"
    pacman -Syu --noconfirm --needed >/dev/null
    pacman -U --noconfirm "$PKG" >/tmp/install.log
    remove() { pacman -R --noconfirm hangtime-gnome >/dev/null; }
    ;;
  *) echo "Unsupported distro: $ID" >&2; exit 1 ;;
esac

fail() { echo "FAIL: $*" >&2; exit 1; }

grep -q "gnome-extensions enable $UUID" /tmp/install.log || fail "post-install note missing"
shell_version=$(gnome-shell --version | sed -nE 's/.* ([0-9]+)\..*/\1/p')
echo "GNOME Shell $shell_version"
[[ "$shell_version" -ge 46 ]] || fail "GNOME Shell $shell_version is older than 46"
grep -q "\"$shell_version\"" "$EXT/metadata.json" || fail "metadata.json doesn't list GNOME $shell_version"
for f in extension.js prefs.js metadata.json stylesheet.css schemas/gschemas.compiled lib/indicator.js icons/hangtime.svg; do
  [[ -f "$EXT/$f" ]] || fail "missing $EXT/$f"
done
[[ -x "$EXT/bin/hangtimed" ]] || fail "hangtimed isn't executable"
version=$(hangtimed --version)
echo "$version"
[[ "$version" == "hangtimed "[0-9]* ]] || fail "unexpected version: $version"
# The schema the extension and its preferences load from the extension directory.
gsettings --schemadir "$EXT/schemas" get org.gnome.shell.extensions.hangtime panel-style >/dev/null \
  || fail "schema doesn't load"
# The backend in demo mode: settings in, a state with all four providers out.
out=$( (printf '{"cmd":"settings"}\n'; sleep 4) | timeout 20 hangtimed --demo | tail -1)
[[ "$out" == *'"type":"state"'* && "$out" == *'"visible":["claude","codex","grok","antigravity"]'* ]] \
  || fail "demo backend: $out"
# Real mode with no CLI installed: finds nothing, doesn't crash.
HOME=$(mktemp -d) timeout 60 hangtimed dump >/tmp/dump.json || fail "dump failed"
grep -q '"installed" : false' /tmp/dump.json || fail "dump: $(head -c 300 /tmp/dump.json)"

remove
[[ ! -e "$EXT" && ! -e /usr/bin/hangtimed ]] || fail "files left after removing the package"
echo "OK: $PRETTY_NAME"
