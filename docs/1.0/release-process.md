# Desktop releases

| Source branch | App version | Git tag | Update feed | GitHub release |
| --- | --- | --- | --- | --- |
| `next` | `1.0.0-next.1` | `v1.0.0-next.1` | `next*.yml` | Prerelease |
| `main` | `1.0.0` | `v1.0.0` | `latest*.yml` | Stable |

These are examples. The desktop version lives in `apps/klein/package.json`. Vendored SDK packages keep their own versions. Each channel advances monotonically. Never reuse a tag. Increment the final preview number for each new nightly candidate worth distributing. A push to either branch runs CI. Only a version tag starts packaging.

## Configure once

- Protect both branches. Require reviewed pull requests, the Ubuntu, Windows and Swift checks, and no force pushes. Restrict `v*` tags to release maintainers.
- Configure a GitHub environment named `release-signing`, restricted to release tags and reviewed by a maintainer. Check the tagged commit and workflow diff before approving use of signing secrets.
- Add environment secrets `WINDOWS_CSC_LINK` (base64 PFX) and `WINDOWS_CSC_KEY_PASSWORD`. The runner must be able to use the signing identity. Hardware-backed signing requires a compatible runner and signing integration.
- Add `RELEASE_GPG_PRIVATE_KEY` (ASCII-armored signing key) and `RELEASE_GPG_PASSPHRASE`. Publish the public key fingerprint through an independently trusted channel. Keep recovery material offline.
- Check that `build.publish` in the app manifest points to a repository whose release feeds and assets are publicly readable. Test from a signed-out browser. Never distribute GitHub credentials in the application.

## Prepare a candidate

1. Target feature and fix PRs at `next`. Use descriptive titles and apply release labels from [the changelog configuration](../../.github/release.yml). Update the desktop version in a reviewed change. Include any migration instructions.
2. For a stable release, freeze new features, merge the tested candidate into `main` with the stable version, then merge stable fixes back into `next`. Cut urgent patches from `main` and forward-port them immediately.
3. On the appropriate branch, pull with `git pull --ff-only` and check `git status`. Run CI and the [launch checklist](launch-checklist.md). Tag the exact reviewed commit. For example, with a configured signing identity, use `git tag -s v1.0.0-next.1 -m "Klein 1.0 preview 1"` and `git push origin refs/tags/v1.0.0-next.1`.
4. The [draft workflow](../../.github/workflows/release.yml) checks the tag, manifest and ancestry, reruns CI, packages Linux x64 AppImage and pacman plus Windows x64 NSIS, verifies Windows signatures, compares installer bytes to the SHA-512 feed and signs per-platform SHA-256 manifests. The draft includes a generated changelog. Missing signing material blocks the draft.
5. Edit the draft to include the most important user-visible changes, known issues, platform requirements, privacy changes, upgrade and rollback steps. A reviewer decides when to publish. Do not publish a partial release.

## Add macOS builds

The project keeps Mac builds on a Mac. Use a fresh checkout with all origin branches and tags, Node 24, the pinned pnpm, Xcode and a Developer ID Application certificate. Supply `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` from the release keychain. Never put these values in tracked files or shell history.

```sh
tag=v1.0.0-next.1
git switch --detach "$tag"
git verify-tag "$tag"
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
bash scripts/package-release.sh "$tag"
(cd release && shasum -a 256 -c SHA256SUMS-mac)
gpg --armor --detach-sign release/SHA256SUMS-mac
gh release upload "$tag" release/*
```

The script checks both architectures, signatures, notarization tickets, ZIP and DMG hashes and blockmaps. Use the same trusted signing key for the checksum file. Verify the target is still a draft before uploading. Run the iOS simulator build in the [development guide](../../README.md#ci) separately for mobile changes.

## Verify and recover

Download each platform's installers, blockmaps, feed, checksum file and signature to an empty folder. Verify the trusted fingerprint, then run `gpg --verify SHA256SUMS-linux.asc SHA256SUMS-linux` and `sha256sum -c SHA256SUMS-linux` or the platform equivalent. The detached signatures are for manual verification. Automatic updates use the GitHub feed, SHA-512 hashes and platform signing checks. Linux auto-update does not verify the detached OpenPGP signature.

If a published build breaks a critical flow, stop promotion, suspend rollout flags where appropriate, publish recovery guidance and prepare a higher patch version from the last known good source. Keep existing artifacts immutable. Test the fix on a copy of a profile already opened by the faulty build. Use the [rollback steps](../../README.md#recovering-an-earlier-build) and [workspace backup instructions](recovery.md) before trying an older binary.
