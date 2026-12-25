# Handling Klein feedback

Choose **F1 → Report issue** on desktop or **Settings → Report Issue** on iOS to open a GitHub draft. It includes the Klein version, platform and prompts based on the [bug report](../../.github/ISSUE_TEMPLATE/bug.yml). The reporter decides what to write and whether to submit. For private reports, suggestions or help without repository access, the email link opens a draft to [hello@yves.computer](mailto:hello@yves.computer).

## Triage a report

1. Check for secrets or private data before copying anything. Keep the original message private. If the report concerns unintended disclosure, credentials or an unexpected agent action, alert the maintainer privately and keep details out of shared issues. If a credential was exposed, recommend revocation by its owner.
2. Start with the affected version, platform, release channel, task and observed result. If information is missing, request a minimal example using fictional files. The optional **Copy diagnostics** preview provides Klein and Electron versions, platform and update status. Keep logs, chat transcripts, exports, project paths, account identifiers and pairing data out of the request.
3. Search for a matching issue. Record the affected build, an anonymized reproduction, the expected result, workaround if verified, and the person following up. Keep the reporter’s address and original message in the support inbox.
4. Reproduce in an isolated profile. For accessibility reports, record the navigation method or assistive technology when relevant. For an interrupted action, confirm which steps completed before trying again. For a recovery problem, protect the original profile and work from a copy. See [recovery](recovery.md).
5. Prioritize the impact. Escalate data loss, compromised permissions, privacy incidents, broken installs and unusable upgrades to the release owner immediately. Flag blocked core journeys, including keyboard access, for the release candidate review. Group requests and minor issues by task.
6. Add a regression test using synthetic data. Verify the fix on the affected platform, record the first fixed version and follow up with the reporter after a build is available. If the issue persists, reopen it with the new reproduction details.

## During a rollout

Assign someone to the inbox and release issues. Check the GitHub and private email drafts on each platform, then discard them. Verify that the user guide matches the build and update **What’s new** in [Help](../../apps/klein/src/renderer/help.tsx). Record recurring blockers and workarounds next to the release notes. Compare reported failures with aggregate release health, keeping identities and conversations out of analytics.

Keep the [desktop guide](../desktop-guide.md) up to date as common questions emerge. Validate any proposed workaround first in a disposable profile, especially for failed upgrades and missing chats.
