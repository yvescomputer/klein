# Klein desktop analytics

The [Klein project](https://ph.yves.computer/project/4/home) on the shared PostHog server has IP address removal enabled and session recording disabled. The desktop sends analytics and flag requests exclusively to `ph.yves.computer`. It retries transient event delivery failures in memory and refuses redirects. The marketing site and iOS companion do not run their own analytics clients.

## What to learn

- **Daily active users (estimated)** counts distinct `analytics_user_id` values on `user_prompt_submitted` per project day. The ID defaults to the installation. Explicitly linked computers share an ID. This is a count of reporting identities, not a census of people. Changing links during the day can split a person across IDs.
- **Activation** measures how many installations finishing setup complete a task in the next 24 hours. People who opt out or leave before finishing setup are unobserved. Do not interpret this as total signup conversion.
- **Retention** compares weekly cohorts with a new turn start. One installation can represent several people and one person can use several installations.
- **Release health** compares the distribution of turn outcomes, session errors, tool errors and renderer crashes by version and platform against a comparable earlier window. Use counts and denominators together.
- **Feature adoption** measures distinct installations using each action. Include repeat use when assessing generated titles and suggestions. An invocation does not imply satisfaction or a correct result.
- **Usage** compares separately reported token counters and costs across providers. Review measurement coverage alongside totals. See [accounting details](tokens.md).

Use the [release dashboard](dashboard.md) for these questions. Record feedback separately with the user's knowledge. Avoid linking it to an installation ID.

## Consent and network behavior

Source and packaged builds use one default-on switch in setup and **Settings → General → Privacy and data**. A new profile makes no analytics or flag requests before setup finishes or is skipped. Existing workspaces start after bootstrap. Set `KLEIN_INTERNAL=1`, `DO_NOT_TRACK=1` or `KLEIN_DISABLE_TELEMETRY=1` to suppress both. Source runs also skip both when `CI` is nonempty or `NODE_ENV=test`. Set process overrides before launching the background service.

The `pnpm app` command uses a separate `Klein-dev` profile and reports `channel=source`. A person running both source and packaged builds can count as two installations.

The workspace owner stores a random installation UUID, optionally followed by a colon and the link UUID, or the word `off` in the profile's `analytics-preference` file. A separate opt-out marker prevents an older workspace backup from silently enabling collection. Switching off cancels pending requests, clears flag decisions and replaces the ID. Switching back on creates a fresh ID. It cannot retract data already transmitted. Network infrastructure still processes source addresses. No event queue is written to disk. Network errors, HTTP 408, 429 and 5xx responses qualify for up to three retries after 30 seconds, 2 minutes and 10 minutes. Each retry uses the original UUID and timestamp. Up to 100 pending timers are retained. Stopping analytics or changing the link cancels pending retries. Flag checks follow their normal schedule.

## Optional linking and country

**Settings → General → Privacy and data → Link analytics across computers** creates or accepts a random analytics code. Linked installations send a SHA-256 digest of this code as `analytics_user_id`. Otherwise they use their installation ID. The installation remains the PostHog `distinct_id` for all events and flags. No PostHog person profiles or historical merges are required. This is independent of machine pairing. An analytics code grants no device access. Unlinking affects only future reports from that installation.

`device_country` is the uppercase two-letter region reported by Electron’s `app.getLocaleCountryCode()` on the desktop host. Missing values are omitted. This measures configured regions, which can differ from physical location. GeoIP stays disabled. Do not infer identity from this property.

## Event contract

[Analytics](../../apps/klein/src/main/analytics.ts) runs in the desktop workspace owner. It uses HTTPS POST to `/i/v0/e/` for individual events and the [PostHog flag evaluation endpoint](https://posthog.com/docs/api/flags) at `/flags/?v=2`. The public project token can ingest data but cannot administer the project. Keep personal keys out of distributed builds. The event envelope carries an event UUID, timestamp, installation ID, analytics user ID, link status, random app run ID, optional system region, OS family, app version and release channel. It disables person profiles and geographic enrichment.

| Event | Additional properties and boundary |
| --- | --- |
| user_prompt_submitted | Desktop or mobile submission dispatched by the UI. Excludes thread orchestration and automatic machine resumes. A dispatched prompt can still fail or be canceled later. |
| app_opened | Once per analytics start, including after re-enabling. Window reloads on the same running host do not double count. |
| onboarding_completed | First-run completion or skip while sharing is enabled |
| agent_turn_started | Local provider from a closed list |
| agent_turn_finished | Provider, outcome, tools used, tool errors, approval count, available numeric token counters, context and USD cost |
| agent_session_failed | Local provider only. Launch errors and agent error events can both contribute. |
| renderer_crashed | Unexpected renderer termination. No stacks, messages, minidumps or window titles. |
| feature_used | A fixed action name for import, summary, usage, workflow, suggestions, generated title, retry, interrupt, cancellation, steering or handoff |
| $feature_flag_called | Known flag key and boolean decision on first use or change |

Turn events exclude replayed remote sessions, subagent events and queued cancellations. A paired device can cause a local turn. No prompts, responses, custom model names, file or project names, tool arguments, chat IDs, device names, URLs, clipboard or screen content go into these properties. Local history and provider requests are described in the [data review](security-review.md).

## Operating the flags

The two [production flags](https://ph.yves.computer/project/4/feature-flags) are `klein-generated-titles` and `klein-composer-suggestions`. Both started at 100% so existing local behavior is preserved. A local off switch always wins. Set a flag's rollout to zero to suspend that action for connected participants. Verify the matching exposure and feature trends. Restore the prior percentage to resume.

The client evaluates at start and every 15 minutes. Offline starts and opted-out clients retain local behavior. A failed refresh keeps the most recent valid in-memory decisions. A missing flag on a successful response disables its action. Remove the check from supported builds before deleting a flag. Never depend on remote flags for authorization, irreversible actions or privacy.

## Verification

Run `pnpm --filter klein exec vitest run test/analytics.test.ts test/token-accounting.test.ts` and the [onboarding smoke test](testing-strategy.md). Use synthetic content and inspect the serialized request in tests, including error branches. Verify both the local preference and the network result. Never send real user content to test a filter. A separate synthetic `ingestion_probe` event is excluded from product metrics.
