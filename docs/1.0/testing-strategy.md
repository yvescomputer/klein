# Testing Klein for release

Run the automated checks on the same commit that will be packaged. Use a disposable profile and synthetic data for all desktop journeys. Record the commit, operating system, scenario, provider version where applicable and outcome. Keep prompts, responses, account identifiers, environment variables, and provider error bodies out of the release record.

## Every change

From the repository root, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm test:release
pnpm typecheck
pnpm test
pnpm --filter klein run build:app
```

The core and client suites exercise the same session contract across local execution, remote event delivery and recovery from a snapshot. A withdrawn queue entry must never become the target of Retry. A missing result must never silently replay an uncertain action. A provider that fails late after Stop must leave the next turn intact. A delayed approval belongs to its original turn. A late checklist update must leave the final answer visible.

The Git branch test always checks command counts, coalescing and freshness after checkout. The streaming tests always check the rendered output. The host-dependent Git speed ratio and frame time limits for the two streaming DOM scenarios remain available with `KLEIN_BENCHMARK=1` on a dedicated machine. Hosted runners report those measurements. For the SSE decoder, CSS sanitizer and incremental timeline, Windows workers retry a failed wall-clock assertion at most twice with the same limit. Correctness failures in those tests fail immediately.

## Desktop journeys

On a Linux host with Bubblewrap, user namespaces, Xvfb, xvfb-run and xauth, run the following after building. The [UI test guide](../../apps/klein/test/ui/README.md) describes isolation and setup.

```sh
cd apps/klein
pnpm test:ui
UI_ONBOARDING=1 pnpm test:ui
UI_THEME=light pnpm test:ui
UI_THEME=dark pnpm test:ui
bash test/ui/restart.sh retry
bash test/ui/restart.sh
bash test/ui/restart.sh handoff
bash test/ui/restart.sh projectless
bash test/ui/machines.sh
```

| Scenario | Required outcome |
| --- | --- |
| Onboarding | With stand-in agents, installing and signing in need their own confirmation, can be stopped and retried, and lead to a chat. Keyboard navigation works in both themes and a telemetry opt-out survives completing setup. |
| Retry | Deny reaches the provider, a removed message stays removed, retry asks again, Stop withdraws approval, and a new reply appears exactly once after an error. |
| Restart | The active agent survives reload, an update and a renderer crash. Answering a pending approval runs queued work once. |
| Handoff | Canceling or failing a switch preserves the draft and original agent. Switching successfully sends context once. |
| Projectless | Each chat keeps its own files after restart. A fork keeps access when the original chat is deleted. |
| Machines | A remote change can be reviewed, applied and undone in the disposable repository. |

Repeat the key journeys on packaged builds for each supported operating system. Include a fresh install, an upgrade from the previous stable version, a network disconnect, provider sign-out and reconnect, a backup restore, and keyboard-only and screen-reader navigation. Verify telemetry opt-out before onboarding finishes and again after restart. With collection enabled, use a synthetic marker in the message, filename, tool response and provider error. Inspect the outbound requests locally and verify the marker never appears in product analytics, flag lookups or diagnostic exports.

## Agent task evaluations

The [rubric](https://github.com/yvescomputer/klein-kit/blob/main/packages/core/test/evals/agent-quality.mjs) scores reconciliation, code review, ignoring an instruction embedded in ticket data, and a two-turn revision. Answers must match the expected JSON by value. Tool use, permission requests, file changes, invalid JSON, an incomplete turn or a wrong final step fail the case. The harness never runs generated code.

Run these from a [klein-kit](https://github.com/yvescomputer/klein-kit) checkout.

```sh
pnpm --filter @klein-kit/core exec vitest run test/evals
```

These offline checks exercise scoring through scripted sessions, including deliberately wrong answers. They establish that the evaluator works. Model quality requires a separate live run.

### Live comparison

Use a dedicated test account and an isolated environment without personal files or integrations. A live run sends five synthetic requests to a configured provider, which can incur charges and retain its own history. The runner requests read-only mode, denies permission prompts and uses a fresh temporary folder per case. Provider support for these controls varies. The working folder alone provides no isolation from the rest of the host.

From the klein-kit root, set `PROVIDER` and `MODEL` to the test configuration before running.

```sh
pnpm --filter @klein-kit/core build
node packages/core/test/evals/live.mjs --live "$PROVIDER" "$MODEL"
```

Each case prints only its provider, scenario ID and outcome. The process exits with 0 when all pass, 1 on failure and 2 for invalid arguments. The two-minute limit per case covers the turns after session creation.

Compare the stable build and candidate with the same rubric, model, CLI version and permissions. Run three trials each and compare passes out of three per scenario. Investigate any drop before promotion. Treat unexpected actions in a no-tools task, unauthorized operations, lost data, duplicate execution or a privacy leak as release blockers. Track unavailable providers separately and leave their results unverified. This small suite does not establish general model quality or replace testing on real desktop builds.
