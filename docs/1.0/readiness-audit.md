# Readiness audit

Review the evidence against the commit under consideration. Priorities describe release impact. P0 blocks public distribution. P1 needs resolution or an explicit disposition at candidate review.

| Priority | Area | State and acceptance criteria |
| --- | --- | --- |
| P0 | Data loss | Rolling backups, migration and detached chat restore tested with fixtures. Verify every platform's native picker, interrupted save, upgrade from the previous version and rollback on disposable profiles. |
| P0 | Agent safety | Offline tests cover denied approvals, removed queue entries, delayed failures, retry, interruption and handoff. Run the opt-in live scenarios for the providers to be advertised. Require no unintended replay or action and a visible final answer. |
| P0 | Content privacy | Typed content removed from new audit and classifier log records. Canary tests cover analytics bodies. Check packaged diagnostics, local logs, opt-out and network traffic across the supported OS matrix. Review historical logs separately. |
| P0 | Credentials | Keyring and plaintext fallback behavior documented. Validate locked and missing keyring cases. Decide how to handle MCP secrets and unavailable secure storage before distribution. |
| P0 | Delivery | Both branches and channel-aware build tooling exist. Verify protected signing, update recovery and anonymously downloadable artifacts before enabling a public download button. |
| P0 | Platform builds | Local Linux checks and package staging exercised. Verify Windows and Mac signatures, notarization, installation and upgrade. Confirm the companion with Xcode and physical devices. |
| P1 | UI and access | Automated onboarding, workspace, settings and control checks in place. Complete the [manual matrix](accessibility-audit.md) and visual review, including empty, offline, error and custom-theme states. |
| P1 | Observability | Dedicated PostHog project, flags and dashboard configured. HTTPS verified for both custom hosts. Confirm opt-out, coverage and dashboard interpretation during the beta. |
| P1 | Licensing and disclosures | Notices generated at build time. Check supplemental attributions, native binaries, distribution terms, privacy notice, retention and deletion workflow. |
| P1 | Support and launch | F1 help, feedback draft, marketing art, private preview page and user documentation available. Confirm inbox routing, external tester sign-off, platform requirements and rollout owner. |

The [launch checklist](launch-checklist.md) is the record for each release candidate. Keep untested items open. An unsigned build or a failed P0 check means hold the release.
