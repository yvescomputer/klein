# Road to 1.0

## 1. Stabilize the preview

Keep new work on `nightly`. Exercise setup, a first useful task, an approval, interruption, recovery and a return visit. Cover every supported desktop platform and one paired phone. Keep the [audit](readiness-audit.md) current. Freeze new features when the candidate scope is agreed. Performance work is outside this release pass.

## 2. Validate the release candidate

Cut a numbered `-next.N` candidate using the [release process](release-process.md). Require passing builds and the [evaluation suite](testing-strategy.md). Exercise signed artifacts on clean profiles and upgrades. Confirm support, privacy, opt-out, accessibility and recovery against the packaged app. Review native licenses and distribute only to authorized preview testers.

## 3. Run a private beta

Recruit testers who have not used Klein before, including keyboard and screen-reader users. Ask them to install, connect an agent, finish a task, review changes, stop a second task and return after restart. Record success, where help was needed and severity using synthetic projects. Keep reports free of real prompts. Resolve every reproducible data-loss, permission, privacy, installation and core-task blocker and repeat the affected checks.

## 4. Promote and monitor

Require a recorded go/no-go decision and a verified release channel. Promote the exact reviewed candidate with the stable version to `main`. Verify signed installers and updater metadata before publishing. Keep the preview access link until real downloads work anonymously. Watch the [dashboard](dashboard.md) and support inbox on launch day and through the first week. Pause rollout when a critical regression appears, restore affected users and forward-port fixes to `nightly`.
