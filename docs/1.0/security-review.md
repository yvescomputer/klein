# Klein desktop privacy and security review

This review covers desktop application code, the local Computer service and the remote session server. It does not certify the runtime environment, third-party providers, the iOS app, hosting controls or compliance with any legal standard. Report concerns through [the private contact](../../SECURITY.md).

## Data boundaries

| Data | Where it goes | Controls and limits |
| --- | --- | --- |
| Chat messages, files and tool results | Local workspace and timelines, selected agents, configured remote hosts and tools as needed for the task | History, recovery copies and exports can contain sensitive text. Follow the [recovery guide](recovery.md). Agents and configured integrations may maintain their own history. |
| Product analytics and flag evaluations | Self-hosted PostHog at `ph.yves.computer` | Both source and packaged builds use random installation, run and event IDs, an optional shared analytics identifier, system country or region, prompt source, timestamps, numeric usage, cost when reported, platform, release, feature and outcome data. No conversation text, replay or screenshots. See [token accounting](tokens.md). A random ID links events across launches. |
| Auto permission decisions | Nowhere: a small model on this computer decides | In a chat on **Auto**, it reads the agent’s request, the folder, the newest 3,000 characters of what the user wrote and up to six actions already approved in the chat. Nothing of that is sent or logged. The first request that needs the model downloads it, 578 MB of public files checked against pinned SHA-256 values. |
| Computer activity | Local `computer/audit/<chat>.jsonl` and in-memory activity list | New records retain tool, chat, app or site and window identifiers, timing, limited controls and permission outcomes. Typed values, key sequences, clipboard contents, filenames, URLs, prompts, approval text and screenshots are excluded from these records. |
| Diagnostics | Preview in Help, then the system clipboard only on request | The report includes Klein and Electron versions, OS family and update state. A crash card copies its fixed title and error class. Error details remain visible locally. Clipboard managers can retain copied text. |
| Report issue | Default browser and GitHub when the user chooses the action | The draft URL contains the template, Klein version and OS family. It may appear in browser history. The user decides whether to submit on GitHub. |
| Credentials | Local workspace and system keyring when available | Server and pairing credentials may fall back to plaintext if encryption is unavailable. The store attempts migration on a later launch with a keyring. MCP environment values, arguments and URLs are stored as plain text. Keep secrets out of these fields. |

To disable both reporting and remote flag checks, turn off **Settings → General → Share usage data and check feature flags**. Both builds also check `KLEIN_DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` at launch. Opting out stops future requests and clears pending retries and local analytics IDs on this device. Re-enabling creates a new ID. Previously received data is separate. A network request may reveal its source address to infrastructure along the way.

## Upgrades from earlier builds

Earlier optional shadow logs may contain user messages and shell commands even when recognizable secrets were masked. Earlier Computer logs may include typed text, copied values and command arguments. This update changes new writes. It leaves existing files alone.

Klein no longer writes a permission log. Review the [profile locations](recovery.md#back-up-the-full-workspace) privately. With Klein and its background service closed, remove older logs you no longer need, including `auto-permission-shadow.jsonl.1` if present. **Open the audit log** in the Computer pane’s ⋯ menu opens the audit folder. Check any separately managed backups too. Never attach raw logs or profile data to a support message. System logs, provider histories and external helper output have their own retention behavior.

## Controls verified in code

- [Desktop](../../apps/klein/src/main/main.ts) and [browser panel](../../apps/klein/src/main/panel-browser.ts) use sandboxed renderers with context isolation and Node integration disabled. The panel has separate browser storage and explicit permission handlers.
- [IPC replies](../../apps/klein/src/shared/ipc-result.ts) return failures as data at the Electron boundary to keep handler exceptions out of stderr. Preload restores the user-facing message. Renderer and remote-session diagnostics omit raw provider errors.
- [Computer audit](https://github.com/yvescomputer/klein-kit/blob/main/packages/computer/src/audit.ts) drops unknown argument fields and free-form helper notes. Linux open and privilege-request shims record only times.
- The [diagnostics preview](../../apps/klein/src/renderer/support-diagnostics.tsx) accepts version strings in a limited format and uses closed sets for platform and update state. The [GitHub draft](../../apps/klein/src/shared/support.ts) includes only the validated Klein version and platform alongside the fixed template. Private email drafts contain no automatic attachments.
- The [workspace store](../../apps/klein/src/main/store.ts) uses restricted file modes for new saves. The settings search index excludes MCP URLs, command lines and environment values.

## Verification before public release

| Priority | Check | Evidence still needed |
| --- | --- | --- |
| P0 | In a disposable packaged profile, send a synthetic marker through a prompt, a failed tool, a rejected approval and an error. Confirm the marker is absent from captured analytics, request logs, support output and diagnostic files. The test conversation itself should contain it. | Inspect outbound bodies and local output on each supported platform. Use a dedicated test project. |
| P0 | Disable sharing on first launch, after a session starts and across a restart with an older workspace backup. Confirm zero new analytics or flag requests while disabled, including during retries. | Packaged network traces for supported platforms. |
| P0 | Exercise keyring available, locked and unavailable states. Confirm existing secrets remain recoverable and choose whether to block new plaintext fallback before public distribution. | Platform matrix and owner decision on fallback and MCP secret storage. |
| P0 | Validate release signing, update origin, recovery, revocation of paired clients and denial of agent requests in an isolated environment. | [Release process](release-process.md) and [test strategy](testing-strategy.md) results attached to candidate. |
| P1 | Check PostHog role access, ingestion proxy logs, deletion process, retention and backups. Confirm the published notice matches actual configuration. | Hosting owner review, including IP handling and retention period. |

Automated coverage lives in desktop tests for `auto-permission`, `ipc-result`, `support-diagnostics`, `settings-search` and `omarchy`, the Computer tests for `audit-privacy`, `log-keys`, `isolation` and `service`, and the server `host` test. Use synthetic values when extending these checks.
