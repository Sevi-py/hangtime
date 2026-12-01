# Hangtime for GNOME

What's left of your AI coding subscriptions, in the GNOME top bar: the same limits, even-pace markers, banked
resets, history chart and heatmap as the macOS menu bar app.

Requires GNOME 46 or later (Ubuntu 24.04+, Fedora 40+, Debian 13+, Arch).

## How it's built

```
GNOME Shell                                     hangtimed (Swift, runs as a child of the extension)
┌──────────────────────────────┐   stdin/out    ┌──────────────────────────────────────────────┐
│ extension.js   top bar item, │ ◀────────────▶ │ App/Providers/*   same code as the macOS app  │
│                menu, notifs  │  JSON lines    │ App/History/*     CLI logs, T3 Code, pricing  │
│ prefs.js       settings      │                │ linux/hangtimed/  timer, actions, notifier    │
└──────────────────────────────┘                └──────────────────────────────────────────────┘
```

- **`linux/gnome-extension/`** is the GNOME Shell extension (GJS). It draws the top bar item and the menu, posts
  notifications and stores settings in GSettings (`org.gnome.shell.extensions.hangtime`).
- **`linux/hangtimed/`** plus the macOS app's provider and history sources (see `Package.swift`) build `hangtimed`,
  the backend. Linux differences in the shared sources are behind `#if os(Linux)`; the macOS code paths are unchanged.
  The extension starts it, pushes settings to it and gets a full state snapshot back after every change. It exits when
  the extension is disabled.

The protocol is documented at the top of `linux/hangtimed/main.swift`.

## Install

**From a release:** download `hangtime-gnome-<version>-<arch>.zip` and run

```sh
git clone https://github.com/Sevi-py/hangtime.git && cd hangtime
linux/install.sh --zip ~/Downloads/hangtime-gnome-<version>-x86_64.zip
```

or `gnome-extensions install --force hangtime-gnome-<version>-x86_64.zip`, then log out and back in and enable
Hangtime in the Extensions app.

**From source:** install Swift 6 ([swiftly](https://www.swift.org/install/linux/) is easiest), then

```sh
linux/install.sh
```

It builds `hangtimed`, installs the extension to `~/.local/share/gnome-shell/extensions/hangtime@sevi-py.github.io`
and enables it. GNOME Shell on Wayland only loads new extension code at login, so log out and back in after the
first install and after updates that change the extension. The backend is restarted right away.

`linux/install.sh --uninstall` removes it.

For a fully static `hangtimed` that runs on any distro (what releases ship), install Swift's
[static Linux SDK](https://www.swift.org/documentation/articles/static-linux-getting-started.html)
(`linux/tests/install-static-sdk.sh` does that for the installed toolchain) and run `linux/package.sh --static`.

## Where things are on Linux

| | macOS | Linux |
| --- | --- | --- |
| Claude credentials | Keychain, then `~/.claude/.credentials.json` | `~/.claude/.credentials.json` (where Claude Code keeps them on Linux) |
| Antigravity credentials | Keychain (`gemini` / `antigravity`) | Secret Service (GNOME Keyring) via `secret-tool lookup service gemini username antigravity` |
| Antigravity sign in | Terminal.app | your terminal (`xdg-terminal-exec`, Ptyxis, Console, GNOME Terminal, …) |
| Codex sign in | browser | browser (`xdg-open`) |
| T3 Code token | Keychain | `~/.config/hangtime/t3-token` (0600) |
| Claude backoff, alerts | UserDefaults | `~/.local/state/hangtime/defaults.plist` |
| Caches | `~/Library/Caches/app.hangtime` | `~/.cache/app.hangtime` |
| Last snapshot | app group `state.json` | `~/.local/share/hangtime/state.json` (handy for scripts and other bars) |
| Settings | UserDefaults | GSettings / dconf |

Not on Linux: desktop widgets and the Control Center control (GNOME has no equivalent), the Dashboard window,
and the in-app updater (update with `linux/install.sh` or a new release zip).

## Development

```sh
swift build                                     # the backend (also builds on macOS, for quick checks)
.build/debug/hangtimed --demo                   # made-up data; type {"cmd":"settings"} and press Enter
.build/debug/hangtimed dump --history           # one real refresh, as JSON
linux/install.sh                                # build + install the extension
journalctl --user -b -f | grep -i hangtime      # logs from the extension and hangtimed
```

Demo mode is also a switch in Settings → About, so the extension can be tried without any CLI installed.

To try extension changes without logging out, run a nested GNOME Shell:
`dbus-run-session -- gnome-shell --nested --wayland` (GNOME 46–48) or `dbus-run-session -- gnome-shell --devkit`
(GNOME 49+).

Checks that CI runs (`.github/workflows/linux.yml`):

```sh
npx eslint@9 --no-config-lookup -c linux/tests/eslint.config.mjs 'linux/**/*.js' 'linux/**/*.mjs'
node --import ./linux/tests/gi-stub.mjs linux/tests/logic.test.mjs
glib-compile-schemas --strict --dry-run linux/gnome-extension/schemas
```
