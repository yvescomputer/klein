# Building Klein

The packages under `packages/` come from [klein-kit](https://github.com/yvescomputer/klein-kit) and are bundled into the app at build time.

## Development

```sh
pnpm install
pnpm app        # build + launch Electron app
pnpm build      # build all packages + app
pnpm typecheck
```

`pnpm typecheck` builds the SDK packages and checks the desktop and computer tests. TypeScript reuses unchanged projects across this command, `pnpm build:packages` and the desktop's `pnpm build:sdk`. When adding a workspace dependency, include it in the consuming project's `tsconfig.json` references. If you remove individual generated files, run `pnpm build:packages --force` to regenerate all outputs. Removing a package's entire `dist` directory also removes its build cache.

`pnpm app` keeps its data in a `Klein-dev` profile next to the installed app's
(`~/.config/Klein-dev` on Linux), so it runs alongside an installed Klein
without touching its chats. Pass `--user-data-dir=<dir>` to use another one.

Like the packaged app, `pnpm app` shares [usage data](1.0/analytics-plan.md)
and checks feature flags by default. Each profile has its own setting.
Turn sharing off in setup or under **Settings → General → Privacy and data**.
Set `KLEIN_DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` before launch to disable
both for that process.

## Packaging

Installers are built with electron-builder (config in `apps/klein/package.json` under `build`):

```sh
pnpm --filter klein dist        # current platform
pnpm --filter klein dist:mac    # dmg + zip
pnpm --filter klein dist:win    # nsis installer
pnpm --filter klein dist:linux  # AppImage + pacman package
pnpm --filter klein dist:pacman # pacman package only
```

On Arch, `./build.sh` builds the pacman package from the latest `origin/main`
and installs it over the current one with `sudo pacman -U`. It builds in its own
worktree (`../klein-wt/release`), never in the checkout it runs from, so a stale
or half-edited checkout can't end up installed. `./build.sh <branch>` builds a
branch instead, and `--build-only` prints the install command instead of running it.

The Arch package owns `/usr/bin/klein`, the command line described under [Opening folders from a terminal](command-line.md#opening-folders-from-a-terminal); builds before it left that path to an install script, so replacing one of those takes `pacman -U --overwrite /usr/bin/klein` once.

Artifacts land in `apps/klein/release/`, next to the `latest*.yml` files the updater reads. The app ships as an asar archive; anything native (`*.node`) is unpacked beside it, and so is klein-kit's Pi permission gate, which Pi loads in its own process (the build fails when it is missing).

### Code signing

macOS builds are signed with the hardened runtime, using `build/entitlements.mac.plist` for the app and `build/entitlements.mac.inherit.plist` for Electron's helper processes. They grant only JIT for V8, plus network client/server (which only take effect under the App Sandbox). Signing and notarization use env vars picked up by electron-builder:

- `CSC_LINK` / `CSC_KEY_PASSWORD` — signing certificate (.p12)
- `APPLE_API_KEY` (path to the .p8 file), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` — notarization and stapling in CI
- Local builds can also use `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` for notarization.

Windows uses `CSC_LINK` / `CSC_KEY_PASSWORD` with an EV certificate. Without credentials the builds stay unsigned.

## Updates

**Settings → Help and about** shows the installed version, channel, update status and release history. Stable builds (`X.Y.Z`) follow the `latest` feed. Previews (`X.Y.Z-next.N`) follow the `next` feed. To switch channels, install the desired build from [Releases](https://github.com/yvescomputer/klein/releases). Klein never automatically downgrades or switches tracks.

To check now, open **Cmd-K** (**Ctrl-K** on Linux) and choose **Check for updates**, or type `update` and press Enter. On macOS, **Help → Check for Updates…** does the same. The palette shows the installed version and channel. When the download is ready, choose **Restart to update** in the palette or the Mac Help menu.

Packaged builds check GitHub 15 seconds after launch and then every six hours. Klein checks the release tag, channel, installer type and presence of SHA-512 hashes before downloading. Electron-updater verifies the download against the release metadata. Once an update is ready, choose **Restart to update** in the toolbar or **File → Restart to Update**. Otherwise Klein installs it on the next normal quit. Development builds skip update checks.

- macOS uses the signed ZIP build.
- Windows uses the full NSIS installer.
- Linux AppImages save a recovery copy before updating. A pacman install only checks for updates and links to the exact release in the palette and Settings. Install its package with `pacman -U`. A package built without the release feed leaves updates to its package manager.

On Linux, run `klein --restart` or press `Ctrl+Shift+R` after installing a package to load the new desktop while the background service keeps threads running. The service updates when idle. The [first upgrade](../apps/klein/README.md#reload-and-update-with-active-chats) from an older desktop needs a normal restart.

### Recovering an earlier build

1. Stop active sessions, quit Klein and back up your workspace. Check the release notes for data migrations before opening your workspace with an older build.
2. Reinstall a known good version from Releases. On Linux you can instead copy `Klein.previous.AppImage` out of the profile’s `update-recovery` directory (normally `~/.config/Klein/update-recovery/`) and run that copy. This restores the executable only.
3. Launch with `KLEIN_DISABLE_UPDATES=1` in the environment to suspend checks on the recovered build. For example, run `KLEIN_DISABLE_UPDATES=1 ./Klein.previous.AppImage`. Keep the variable set for each launch until a fixed release is available, then remove it to resume checks.

See the [release process](1.0/release-process.md) for signed installer builds, update feeds, the generated changelog and rollback. The GitHub updater needs anonymous read access to the release and its assets. Verify that access before advertising automatic updates.

## CI

Pull requests and pushes to `nightly` and `main` run linting, release tests, type checks, unit tests, a production desktop build and a high-severity dependency audit on Ubuntu and Windows. Linux also tests the shared Swift helper logic and runs [isolated desktop checks](../apps/klein/test/ui/README.md) for keyboard navigation, accessibility and the onboarding opt-out. Use Node 24 and the pnpm version in the root manifest. Run `pnpm lint` for blocking checks or `pnpm exec oxlint packages apps/klein scripts` to include advisory warnings.

Desktop releases run CI on Ubuntu and macOS at the selected commit, including Swift tests on both platforms. Windows checks run separately on branch pushes and pull requests. To check the iOS app on a Mac, run `cd apps/klein-ios && xcodegen generate && xcodebuild -project Klein.xcodeproj -scheme Klein -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`.
