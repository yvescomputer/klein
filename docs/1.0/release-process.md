# Desktop releases

The [desktop release workflow](../../.github/workflows/release.yml) builds Linux x64 (AppImage and pacman) and macOS (DMG and ZIP for Apple Silicon and Intel). Windows stays in ordinary CI and has no role in publishing.

| Source | Trigger | Example tag | Update feeds | GitHub release |
| --- | --- | --- | --- | --- |
| `next` | Daily at 02:17 UTC or manual run from `main` | `v0.1.1-next.123` | `next-linux.yml`, `next-mac.yml` | Published prerelease |
| `main` | Push a stable version tag | `v0.1.1` | `latest-linux.yml`, `latest-mac.yml` | Draft for review |

## Configure once

1. Put the workflow and scripts on both branches. GitHub schedules the workflow from `main`. It runs the checked-out source and build scripts from `next` for nightlies. Protect both branches against unreviewed changes and force pushes, especially changes to workflows, dependencies and build scripts. Restrict stable tag creation to maintainers and allow the workflow to create nightly tags.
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

## Run a nightly

Use **Actions → Desktop release → Run workflow** on `main` for an extra run. Manual runs default to verification only. Clear that option to publish a nightly. The workflow resolves `next` once and uses that commit for CI, both builds and the new tag. A commit with a nightly tag is skipped. The version combines the desktop base in `apps/klein/package.json` with `-next.` and the workflow run number. The source manifest and SDK versions stay unchanged. Keep the base version moving forward and never reuse tags.

Both channels rerun CI on Ubuntu and macOS, verify the packaged Linux helpers, verify Mac signatures and notarization, compare installers against the SHA-512 update feeds and sign both SHA-256 manifests. Missing signing credentials or a failed build blocks publication. Once all assets are ready, a nightly is published as a prerelease and never marked latest.

## Prepare a stable release

1. Merge the tested candidate into `main` with a new stable desktop version. Use descriptive PR titles and [changelog labels](../../.github/release.yml). Forward-port any stable fixes to `next`.
2. Review the [launch checklist](launch-checklist.md). In a clean checkout of `main`, run `git pull --ff-only` and tag the exact reviewed commit. For example, for version `0.1.1`, run `git tag -s v0.1.1 -m "Klein 0.1.1"` and `git push origin refs/tags/v0.1.1`. The workflow checks the tag against the manifest and the history of `main`.
3. Review the generated draft in [Releases](https://github.com/yvescomputer/klein/releases). Verify both platforms, test installation and updates, and add known issues, platform requirements, privacy changes, upgrade and rollback steps. Publish the draft as the latest stable release after approval.

## Verify and recover

Download each platform's installers, blockmaps, feed, checksum file and signature to an empty folder. Verify the trusted fingerprint, then run `gpg --verify SHA256SUMS-linux.asc SHA256SUMS-linux` and `sha256sum -c SHA256SUMS-linux` or the platform equivalent. The detached signatures are for manual verification. Automatic updates use the GitHub feed, SHA-512 hashes and platform signing checks. Linux auto-update does not verify the detached OpenPGP signature.

If a published build breaks a critical flow, stop promotion, suspend rollout flags where appropriate, publish recovery guidance and prepare a higher patch version from the last known good source. Keep existing artifacts immutable. Test the fix on a copy of a profile already opened by the faulty build. Use the [rollback steps](../building.md#recovering-an-earlier-build) and [workspace backup instructions](recovery.md) before trying an older binary.
