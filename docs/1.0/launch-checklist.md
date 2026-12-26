# Klein 1.0 launch decision

Copy this checklist into the candidate review. Record the tag, commit, release owner, reviewers, date, build links and test evidence. Leave unverified items open. A failed mandatory check blocks promotion.

## Before signing

- [ ] The scope is frozen and all data-loss, permission, security, crash and installation blockers are closed. Every remaining issue has a documented disposition and owner.
- [ ] Ubuntu and macOS checks, Swift tests and both desktop builds pass at the pinned commit. Review dependency advisories and third-party license notices. Confirm the draft targets the pinned branch commit and the packaged version matches the planned tag.
- [ ] On a physical Mac, run `pnpm test` and `swift test --package-path apps/klein/native/klein-computer-mac`. Grant the test runner Accessibility and Screen Recording for the TextEdit checks. Confirm that the background interaction suite runs, video frames arrive, and ending a session releases input promptly during long typing. These desktop, encoder and latency checks require a physical Mac and run separately from hosted CI.
- [ ] Run the isolated desktop tests with synthetic data. Verify keyboard navigation, focus return, screen reader output, contrast, scaling and reduced motion in both themes.
- [ ] Exercise onboarding from an empty profile, unavailable agents, sign-in, model selection, one successful task, denial of a sensitive action, cancellation, retry, offline recovery and restart.
- [ ] Verify analytics opt-out before first use and after restart. Inspect test traffic for prompts, replies, paths, file contents and credentials. Confirm only approved metric fields arrive. Test fallback behavior with flags unreachable.
- [ ] Test upgrade from the previous public build, interrupted writes, backup and restore, revoked device access, and rollback on disposable profiles.

## Before publishing

- [ ] Verify signatures and hashes using [the release process](release-process.md). Install the real artifacts on Linux x64 and both supported Mac architectures. Check the right updater feed on each channel and confirm pacman installs remain manual.
- [ ] Run a private preview and resolve reproducible blockers. Confirm that support, security reporting, privacy disclosures, terms, changelog, recovery and known issues are available.
- [ ] Review download links and release copy. Ensure screenshots contain only synthetic or cleared content. Assign the person who will monitor rollout and the person who can issue a patch.
- [ ] Verify the draft contains all platform assets, feed files and signatures, has the intended prerelease state and no secrets or debug output. Record the release owner's go/no-go decision.

## After publishing

- [ ] Test unauthenticated release downloads, update discovery and clean installation on each platform. Watch startup failures, task completion, opt-out reports, support requests and update errors during the first day and first week.
- [ ] For a critical regression, pause promotion, share recovery guidance and follow the hotfix procedure. Log the decision, affected versions, remediation and verification.
