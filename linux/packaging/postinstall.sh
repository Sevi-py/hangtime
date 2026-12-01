#!/bin/sh
# Shown by apt, dnf, zypper and pacman after installing or updating the package.
cat <<'MSG'

Hangtime for GNOME is installed.
  - Log out and back in (GNOME Shell loads new or updated extensions at login).
  - Turn it on in the Extensions app, or run:  gnome-extensions enable hangtime@sevi-py.github.io

MSG
exit 0
