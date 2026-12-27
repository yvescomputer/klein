# Desktop releases

The [desktop release workflow](../../.github/workflows/release.yml) builds Linux x64 (AppImage and pacman) and macOS (DMG and ZIP for Apple Silicon and Intel). Windows stays in ordinary CI and has no role in publishing.

| Source | Trigger | Example tag | Update feeds | GitHub release |
| --- | --- | --- | --- | --- |
| `nightly` | Daily at 02:17 UTC | `v1.1.0-next.123` | `next-linux.yml`, `next-mac.yml` | Published prerelease |
| `main` | By hand | `v1.0.0` | `latest-linux.yml`, `latest-mac.yml` | Draft for review |

## Configure once

1. Put the workflow and scripts on both branches. GitHub schedules the workflow from `main`. It runs the checked-out source and build scripts from `nightly` for nightlies. Protect both branches against unreviewed changes and force pushes, especially changes to workflows, dependencies and build scripts. Restrict stable tag creation to maintainers and allow the workflow to create releases for the pinned commits.
2. In [repository environments](https://github.com/yvescomputer/klein/settings/environments), create `release-signing`. Allow deployments from the **branch** `main` (including scheduled runs) and **tags** `v*`. A required reviewer here pauses every nightly. Stable publication has a separate manual draft review.
3. Store the following secrets in that environment. Keep credentials out of the repository, build artifacts and command history.

| Secret | Value |
| --- | --- |
| `CSC_LINK` | Base64-encoded Developer ID Application certificate and private key exported as a password-protected P12 |
| `CSC_KEY_PASSWORD` | P12 password |
| `APPLE_API_KEY_P8` | Contents of the App Store Connect team key file (.p8) for notarization, with the Developer role |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | Key ID and issuer ID from App Store Connect |
| `RELEASE_GPG_PRIVATE_KEY`, `RELEASE_GPG_PASSPHRASE` | ASCII-armored checksum signing key and passphrase |

The [checksum verification key](Klein-Releases.asc) has fingerprint `DA99 8249 246D F869 8530 E651 360E A5C3 E336 581F`. Verify it through an independently trusted channel before importing it. Keep recovery material offline. Confirm the app's `build.publish` repository serves the feeds and assets to signed-out users.

## Daily release checks

`nightly` gets at most one **scheduled** release build attempt per UTC calendar day. Stable releases are only built by hand. The scheduled check skips the build if the source tree matches the latest attempt, including a manual build. An empty commit or changes reverted before the check do not trigger a build. A failed or cancelled scheduled attempt still counts for that day.

Use **Actions → Desktop release → Run workflow** on `main` and select `nightly` or `main` as the source. Leave **Preview only** checked to inspect the plan. Clear it to build immediately, even on the same commit or after another build that day. Each manual nightly gets a new version. Start a fresh **Run workflow** for each retry so it gets a new run number. Nightlies publish as prereleases and stable builds create review drafts.

Manual attempts never use the scheduled allowance. If the branch changes after a manual build and today's scheduled attempt is still available, the scheduled check can build the new source. The workflow serializes builds per branch and records versions in GitHub Deployments (`desktop-nightly` or `desktop-main`, tasks `desktop-build` and `desktop-manual`). Keep these records for source comparisons and draft version tracking.

Nightly builds keep the `-next.N` version suffix and `next` updater feeds for compatibility. The number comes from the workflow run. The workflow applies versions during packaging and leaves the source and SDK manifests unchanged.

Both channels rerun CI on Ubuntu and macOS while the installers are packaged, verify the packaged Linux helpers, verify Mac signatures and notarization, compare installers against the SHA-512 update feeds and sign both SHA-256 manifests. Missing signing credentials, failed CI or a failed build blocks publication. Once all assets are ready, a nightly is published as a prerelease and never marked latest.

## Version numbers

`apps/klein/package.json` names the next planned release. After it is published, versions count up from the newest stable tag, so the manifest needs no edit after a release.

| Newest stable | Manifest | Next nightly | Next stable |
| --- | --- | --- | --- |
| None | `1.0.0` | `1.0.0-next.N` | `1.0.0` |
| `1.0.0` | `1.0.0` | `1.1.0-next.N` | `1.0.1`, or `1.1.0` or `2.0.0` with **bump** |
| `1.4.2` | `2.0.0` | `2.0.0-next.N` | `2.0.0` |

Choose **patch** for fixes made on `main`, **minor** after merging `nightly` into `main`, and **major** for breaking changes. A draft keeps its version. A failed build gives it back.

## Review a stable release

1. Merge the tested candidate into `main`. Use descriptive PR titles and [changelog labels](../../.github/release.yml). Forward-port stable fixes to `nightly`.
2. Check the stable draft against the pinned commit, generated version and [launch checklist](launch-checklist.md). Publish only the reviewed candidate. A later build gets the next version.
3. Review the generated draft in [Releases](https://github.com/yvescomputer/klein/releases). Verify both platforms, test installation and updates, and add known issues, platform requirements, privacy changes, upgrade and rollback steps. Publish the draft as the latest stable release after approval.

## Verify and recover

Download each platform's installers, blockmaps, feed, checksum file and signature to an empty folder. Verify the trusted fingerprint, then run `gpg --verify SHA256SUMS-linux.asc SHA256SUMS-linux` and `sha256sum -c SHA256SUMS-linux` or the platform equivalent. The detached signatures are for manual verification. Automatic updates use the GitHub feed, SHA-512 hashes and platform signing checks. Linux auto-update does not verify the detached OpenPGP signature.

If a published build breaks a critical flow, stop promotion, suspend rollout flags where appropriate, publish recovery guidance and prepare a higher patch version from the last known good source. Keep existing artifacts immutable. Test the fix on a copy of a profile already opened by the faulty build. Use the [rollback steps](../building.md#recovering-an-earlier-build) and [workspace backup instructions](recovery.md) before trying an older binary.
