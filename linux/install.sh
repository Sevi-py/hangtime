#!/usr/bin/env bash
# Installs (or updates) Hangtime for GNOME for the current user.
#
#   linux/install.sh                 build from this checkout and install
#   linux/install.sh --zip <file>    install a downloaded hangtime-gnome-<version>-<arch>.zip
#   linux/install.sh --binary <path> install with a prebuilt hangtimed
#   linux/install.sh --uninstall
#
# The extension goes to ~/.local/share/gnome-shell/extensions/hangtime@sevi-py.github.io and is enabled.
# On Wayland, GNOME Shell only loads new or changed extension code after you log out and back in; the backend
# (hangtimed) is restarted right away.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

UUID=hangtime@sevi-py.github.io
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
ZIP=""
PACKAGE_ARGS=()
UNINSTALL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --zip) ZIP="$2"; shift 2 ;;
    --binary) PACKAGE_ARGS+=(--binary "$2"); shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

have() { command -v "$1" >/dev/null 2>&1; }

shell_knows() {
  have gnome-extensions && gnome-extensions list 2>/dev/null | grep -qx "$UUID"
}

# Adds or removes the UUID in org.gnome.shell enabled-extensions (works before GNOME Shell has seen the extension).
set_enabled() {
  have gsettings || return 0
  local current new
  current=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || echo "@as []")
  current=${current#@as }
  if [[ "$1" == on ]]; then
    [[ "$current" == *"'$UUID'"* ]] && return 0
    if [[ "$current" == "[]" ]]; then new="['$UUID']"; else new="${current%]}, '$UUID']"; fi
  else
    new=$(echo "$current" | sed -E "s/, '$UUID'//; s/'$UUID', //; s/'$UUID'//")
  fi
  gsettings set org.gnome.shell enabled-extensions "$new"
}

if [[ $UNINSTALL == 1 ]]; then
  shell_knows && gnome-extensions disable "$UUID" 2>/dev/null || true
  set_enabled off
  rm -rf "$DEST"
  echo "Uninstalled. Settings stay in dconf (/org/gnome/shell/extensions/hangtime/), caches in ~/.cache/app.hangtime."
  exit 0
fi

if have gnome-shell; then
  major=$(gnome-shell --version 2>/dev/null | sed -nE 's/.* ([0-9]+)\..*/\1/p')
  if [[ -n "$major" && "$major" -lt 46 ]]; then
    echo "Hangtime needs GNOME 46 or later (this is GNOME $major)." >&2
    exit 1
  fi
fi

STAGE="$(mktemp -d)/$UUID"
trap 'rm -rf "$(dirname "$STAGE")"' EXIT
if [[ -n "$ZIP" ]]; then
  mkdir -p "$STAGE"
  if have unzip; then unzip -q "$ZIP" -d "$STAGE"; else python3 -m zipfile -e "$ZIP" "$STAGE"; fi
  chmod 755 "$STAGE/bin/hangtimed"
  have glib-compile-schemas && glib-compile-schemas "$STAGE/schemas"
else
  "$ROOT/linux/package.sh" --stage "$STAGE" "${PACKAGE_ARGS[@]+"${PACKAGE_ARGS[@]}"}"
fi

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
cp -R "$STAGE" "$DEST"
set_enabled on

echo "Installed Hangtime $(sed -nE 's/.*"version-name": "([^"]*)".*/\1/p' "$DEST/metadata.json") to $DEST"
if shell_knows; then
  # Restart it so the new hangtimed runs now. New top bar code needs a new session on Wayland.
  gnome-extensions disable "$UUID" 2>/dev/null || true
  gnome-extensions enable "$UUID" 2>/dev/null || true
  echo "The backend was restarted. Log out and back in to load the new top bar code."
else
  echo "Log out and back in to start Hangtime (GNOME Shell loads new extensions at login)."
fi

if [[ "$(gsettings get org.gnome.shell disable-user-extensions 2>/dev/null)" == "true" ]]; then
  echo "Note: user extensions are turned off. Turn them on in the Extensions app."
fi
if ! have secret-tool; then
  echo "Note: Antigravity's login is read with secret-tool (package libsecret-tools on Debian/Ubuntu, libsecret elsewhere)."
fi
