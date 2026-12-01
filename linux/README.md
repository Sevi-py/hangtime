# Hangtime for GNOME

What's left of your AI coding subscriptions, in the GNOME top bar: the same limits, even-pace markers, banked
resets, history chart and heatmap as the macOS menu bar app.

Requires GNOME 46 or later: Ubuntu 24.04+, Debian 13+, Fedora 40+, RHEL 10 and its rebuilds, openSUSE Tumbleweed
and Leap 16, Arch, and other distributions with a current GNOME.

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

Every [release](https://github.com/Sevi-py/hangtime/releases/latest) has packages for x86_64 and ARM64. Pick the
command for your distribution; each one installs the newest release.

**Ubuntu 24.04+, Debian 13+** (and other GNOME distributions based on them)

```sh
wget -O /tmp/hangtime-gnome.deb "https://github.com/Sevi-py/hangtime/releases/latest/download/hangtime-gnome_$(dpkg --print-architecture).deb"
sudo apt install /tmp/hangtime-gnome.deb
```

**Fedora 40+, RHEL / CentOS Stream / AlmaLinux / Rocky Linux 10**

```sh
sudo dnf install "https://github.com/Sevi-py/hangtime/releases/latest/download/hangtime-gnome.$(uname -m).rpm"
```

**openSUSE Tumbleweed, Slowroll, Leap 16**

```sh
sudo zypper install --allow-unsigned-rpm "https://github.com/Sevi-py/hangtime/releases/latest/download/hangtime-gnome.$(uname -m).rpm"
```

**Arch Linux, Manjaro, EndeavourOS**

```sh
curl -fL -o /tmp/hangtime-gnome.pkg.tar.zst "https://github.com/Sevi-py/hangtime/releases/latest/download/hangtime-gnome-$(uname -m).pkg.tar.zst"
sudo pacman -U /tmp/hangtime-gnome.pkg.tar.zst
```

**Any other distribution** (Fedora Silverblue and other atomic desktops, NixOS, Gentoo, Void, Solus, …): install it
for your user only. The backend is a static binary, so it runs everywhere.

```sh
curl -fL -o /tmp/hangtime-gnome.zip "https://github.com/Sevi-py/hangtime/releases/latest/download/hangtime-gnome-$(uname -m).zip"
gnome-extensions install --force /tmp/hangtime-gnome.zip
```

**Then turn it on.** GNOME Shell only loads new extensions at login: log out and back in, then turn Hangtime on in
the Extensions app, or run

```sh
gnome-extensions enable hangtime@sevi-py.github.io
```

To **update**, run the same commands again and log out and back in. The distribution packages install the
extension for all users (`/usr/share/gnome-shell/extensions/`) and add `hangtimed` to `/usr/bin`; if a per-user copy
exists too (`~/.local/share/gnome-shell/extensions/`), GNOME uses that one.

| | Uninstall |
| --- | --- |
| Ubuntu, Debian | `sudo apt remove hangtime-gnome` |
| Fedora, RHEL | `sudo dnf remove hangtime-gnome` |
| openSUSE | `sudo zypper remove hangtime-gnome` |
| Arch | `sudo pacman -R hangtime-gnome` |
| per-user zip | `gnome-extensions uninstall hangtime@sevi-py.github.io` |

Settings stay in dconf (`/org/gnome/shell/extensions/hangtime/`) and caches in `~/.cache/app.hangtime`.

Antigravity's login is read with `secret-tool`. The `.deb` and `.rpm` packages pull it in; on Arch it's in
`libsecret`, which GNOME normally installs already.

### From source

Install Swift 6 with [swiftly](https://www.swift.org/install/linux/), then

```sh
git clone https://github.com/Sevi-py/hangtime.git && cd hangtime
linux/install.sh
```

On Fedora 41 and later, swiftly needs `swiftly init --platform fedora39` and these packages:
`sudo dnf install gcc glibc-devel libcurl-devel libedit-devel libicu-devel sqlite-devel libuuid-devel libxml2-devel python3-devel libstdc++-devel libstdc++-static`.

`install.sh` builds `hangtimed`, installs the extension for your user
(`~/.local/share/gnome-shell/extensions/hangtime@sevi-py.github.io`) and enables it. GNOME Shell on Wayland only
loads new extension code at login, so log out and back in after the first install and after updates that change the
extension. The backend is restarted right away. `linux/install.sh --uninstall` removes it, and
`linux/install.sh --zip <file>` installs a downloaded release zip.

### Packages

`linux/package.sh` builds the zip; `--formats all` also builds the `.deb`, `.rpm` and Arch package (with
[nFPM](https://nfpm.goreleaser.com), downloaded to `.build/tools` when it isn't installed). Releases use
`--static`, a fully static `hangtimed` linked against musl that runs on any distribution: install Swift's
[static Linux SDK](https://www.swift.org/documentation/articles/static-linux-getting-started.html) first
(`linux/tests/install-static-sdk.sh` does that for the installed toolchain).

```sh
linux/package.sh --static --formats all     # → dist/linux/
```

`linux/tests/test-packages.sh` installs them with the distribution's package manager, checks them and removes them
again. CI runs it on Ubuntu 24.04 and 26.04, Debian 13, Fedora, openSUSE Tumbleweed and Arch, on x86_64 and ARM64:

```sh
podman run --rm -v "$PWD:/src:ro,z" fedora:latest /src/linux/tests/test-packages.sh /src/dist/linux
```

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
and the in-app updater (update with your package manager, see [Install](#install)).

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
