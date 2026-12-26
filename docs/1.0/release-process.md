# Desktop releases

The [desktop release workflow](../../.github/workflows/release.yml) builds Linux x64 (AppImage and pacman) and macOS (DMG and ZIP for Apple Silicon and Intel). Windows stays in ordinary CI and has no role in publishing.

| Source | Trigger | Example tag | Update feeds | GitHub release |
| --- | --- | --- | --- | --- |
| `nightly` | Daily at 02:17 UTC | `v0.1.1-next.123` | `next-linux.yml`, `next-mac.yml` | Published prerelease |
| `main` | Daily at 03:17 UTC | `v0.1.1` | `latest-linux.yml`, `latest-mac.yml` | Draft for review |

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

The two branches have independent limits of one release build attempt per UTC calendar day. Each check compares the branch's Git tree with its last attempt. An empty commit or changes reverted before the next check do not trigger a build. Changes after a build wait for the next day. The first check of each branch has no previous attempt and is eligible.

The workflow serializes each branch and records its pinned commit and version in GitHub Deployments (`desktop-nightly` or `desktop-main`, task `desktop-build`) before starting CI. A failed or cancelled attempt consumes the slot. Fix the source before the next daily check. Keep these records so the workflow can identify unchanged source and reserved versions. Reruns and tag pushes cannot trigger a second package build. Ordinary PR and push CI continues independently.

Use **Actions → Desktop release → Run workflow** on `main` and select a source branch. The default preview shows the decision without consuming a slot, packaging or publishing. Clear preview to use today's slot early under the same checks.

Nightly builds keep the `-next.N` version suffix and `next` updater feeds for compatibility. The number comes from the workflow run. Stable builds take the next patch above the last reserved or tagged stable version, or use a higher version from `apps/klein/package.json`. With no prior version, the first build increments the manifest patch. The workflow applies versions during packaging and leaves the source and SDK manifests unchanged.

Both channels rerun CI on Ubuntu and macOS, verify the packaged Linux helpers, verify Mac signatures and notarization, compare installers against the SHA-512 update feeds and sign both SHA-256 manifests. Missing signing credentials or a failed build blocks publication. Once all assets are ready, a nightly is published as a prerelease and never marked latest.

## Review a stable release

1. Merge the tested candidate into `main`. Set a higher desktop version in the manifest for a planned minor or major release. Use descriptive PR titles and [changelog labels](../../.github/release.yml). Forward-port stable fixes to `nightly`.
2. Check the stable draft against the pinned commit, generated version and [launch checklist](launch-checklist.md). Publish only the reviewed candidate. An older draft can be superseded by a later daily build.
3. Review the generated draft in [Releases](https://github.com/yvescomputer/klein/releases). Verify both platforms, test installation and updates, and add known issues, platform requirements, privacy changes, upgrade and rollback steps. Publish the draft as the latest stable release after approval.

## Verify and recover

Download each platform's installers, blockmaps, feed, checksum file and signature to an empty folder. Verify the trusted fingerprint, then run `gpg --verify SHA256SUMS-linux.asc SHA256SUMS-linux` and `sha256sum -c SHA256SUMS-linux` or the platform equivalent. The detached signatures are for manual verification. Automatic updates use the GitHub feed, SHA-512 hashes and platform signing checks. Linux auto-update does not verify the detached OpenPGP signature.

If a published build breaks a critical flow, stop promotion, suspend rollout flags where appropriate, publish recovery guidance and prepare a higher patch version from the last known good source. Keep existing artifacts immutable. Test the fix on a copy of a profile already opened by the faulty build. Use the [rollback steps](../building.md#recovering-an-earlier-build) and [workspace backup instructions](recovery.md) before trying an older binary.
