# Agent notes for Hangtime

## Installing / updating the app

When the user asks you to install or update the app after making changes, run:

```sh
./scripts/install.sh
```

Never just copy a build into `/Applications` by hand. The script makes sure that:

1. The app gets a Release build with a fresh build number (`CURRENT_PROJECT_VERSION`), so WidgetKit treats it as
   a new version.
2. The running `Hangtime` is quit, and so is the old widget extension process (`HangtimeWidgets.appex`).
3. `/Applications/Hangtime.app` is **replaced** with the new build. There must only ever be this one installed copy.
4. The new widget extension is registered with macOS (`pluginkit -a`, `lsregister -f`).
5. `chronod` is restarted, so widgets already placed on the desktop or in Notification Center reload from the new
   build. The user should never have to remove and re-add widgets.
6. The new app is launched.

Afterwards, check that it worked:

- `pgrep -x Hangtime`: the app is running.
- `pgrep -lf HangtimeWidgets`: the widget extension runs from `/Applications/Hangtime.app`.
- `pluginkit -m -v -i app.hangtime.mac.widgets`: exactly one registration, pointing at `/Applications`.

If the script fails, fix the cause. Don't fall back to a debug build in `build/`.

Then commit and push to `origin main` (the remote is https://github.com/Sevi-py/hangtime).

## Project basics

- Run `xcodegen generate` after adding or removing files. `project.yml` is the source of truth, and
  `Hangtime.xcodeproj` is generated from it.
- Debug builds have two diagnostic modes:
  - `Hangtime --dump [--history]` prints everything the app fetched as JSON.
  - `Hangtime --render <dir>` renders the panel, settings, Dashboard and widgets to PNGs (@2x) in light and dark
    mode. Options: `--providers claude,codex`, `--limits-provider <id>`, `--gauge-provider <id>`, `-AppleLocale en_US`.
- Don't click around the user's real menu bar to test. Use `--render` or `--dump` instead.
- Never redeem a banked reset while testing.
- Never refresh the CLIs' OAuth tokens yourself. Let the CLI do it; otherwise it gets signed out.
- Claude's usage endpoint is heavily rate limited (per token, and the token is shared with other tools). Don't
  hammer it with test requests.

## Releases

- Only release when the user asks. `./scripts/release.sh <x.y.z>` bumps `MARKETING_VERSION` on main, and that push
  makes GitHub Actions build, notarize and publish. Don't bump `MARKETING_VERSION` for any other reason.
- `./scripts/build-release.sh <x.y.z>` is a dry run (signed, notarized artifacts in `dist/`), safe for testing.
- The Homebrew cask lives in https://github.com/Sevi-py/homebrew-tap (`Casks/hangtime.rb`). The release workflow
  updates it with the `TAP_DEPLOY_KEY` deploy key; see `docs/RELEASING.md`.
- Signing team is `8XX544GLPH` (Flarely e.U.). The app group is team-prefixed, so changing the team changes where
  widget-shared settings live.
- The in-app updater (`App/Support/Updater.swift`) only accepts updates signed by that team and notarized.
- Settings and the setup-assistant flags live in `UserDefaults` for `app.hangtime.mac`; never move them, or updates
  would look like first launches.
- Don't change the bundle IDs (`app.hangtime.mac*`), the app group, Keychain services or cache paths: users would
  lose their settings and placed widgets.

## Linux (GNOME)

- `linux/gnome-extension/` is a GNOME Shell extension (GJS, GNOME 46+); `linux/hangtimed/` plus the shared provider
  and history sources (listed in `Package.swift`) build the `hangtimed` backend with SwiftPM. Details in
  `linux/README.md`.
- Shared sources stay macOS-first: put Linux behavior behind `#if os(Linux)` and leave the macOS code paths as they
  are. After touching shared files, check both `swift build` (backend) and the Xcode build.
- `swift build` works on macOS too, for quick checks. Don't run the macOS-built `hangtimed` against Claude without a
  reason: it shares `~/Library/Caches/app.hangtime/claude-usage.json` with the app but not its backoff state.
- Linux release assets (built by `linux/package.sh --static --formats all`, attached by the release workflow) are
  named `hangtime-gnome*` with no version: `hangtime-gnome-<arch>.zip`, `hangtime-gnome_<debarch>.deb`,
  `hangtime-gnome.<arch>.rpm`, `hangtime-gnome-<arch>.pkg.tar.zst`. The install commands in `linux/README.md` use
  `releases/latest/download/<name>`, so keep these names. Never name a release asset `Hangtime*.zip` besides the
  macOS app: the macOS updater picks the first one.
- Package changes: run `linux/tests/test-packages.sh` in distro containers (see `linux/README.md`, Packages).
- Test the extension in a headless GNOME Shell (`gnome-shell --headless --virtual-monitor 1600x1000` in its own
  D-Bus session and dconf), not in the user's running session.

