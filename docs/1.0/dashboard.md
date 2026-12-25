# Klein adoption and release health

Open the private dashboard in PostHog with access to the Klein project. This dashboard covers desktop installations that share usage data. One person can have several installations. Opt-outs, offline use and failed requests can all reduce the counts.

## Reviewing a release

1. Filter by the `next` channel and the candidate's `app_version`. Confirm that launches and turn starts are arriving before interpreting an empty crash chart. Compare the same number of complete days with `stable`. Match the platform when investigating an OS-specific regression.
2. Look for a change in the mix of turn outcomes. Compare the number of window crashes and session failures with the volume of active installations and turns. Check the affected app versions and providers before drawing conclusions from a change in total failures.
3. Use the onboarding funnel to check whether installations reach a successful turn within 24 hours. Wait a full day after the last onboarding in the cohort before comparing conversion. Weekly retention needs a later week of activity.
4. Check token and cost coverage before comparing providers. Sparse reporting can make a release appear cheaper. See [token accounting](tokens.md) for overlap, missing counters and provider differences.

## Reading the charts

The trends and funnel default to the last 14 days. Retention uses weekly cohorts over eight intervals. These charts support investigation. They have no automated release thresholds.

| Charts | What they measure |
| --- | --- |
| Daily active installations and adoption by version | Distinct installations opening Klein, starting a turn or completing a turn each day. Version adoption uses turn starts. A continuously running app can start turns without opening again. |
| Onboarding to first success | An `onboarding_completed` event followed within one day by an `agent_turn_finished` event with `outcome=completed`. The funnel starts at setup completion, so it cannot measure abandonment before that point. |
| Weekly agent retention | Installations starting a turn that also start a turn in a subsequent week. Returning installations can enter more than one cohort. |
| Turn outcomes and volume by provider | Final turn events grouped by `outcome` or `provider`. Interruptions, errors and limits are separate outcomes. Turns with no final event are absent. |
| Window crashes and agent session failures | Counts of `renderer_crashed` by version and `agent_session_failed` by provider. A process failure can prevent reporting. |
| Feature adoption | Distinct installations sending `feature_used` for each feature. An installation can appear under multiple features. |
| Reported token usage and costs | Daily sums of provider-reported token counters and USD cost. Keep each token series separate. |
| Usage coverage by field | Completed turns compared with the subset reporting each of input, output or cost. A reported zero counts as present. |

## Verification

All 12 saved queries ran successfully in the self-hosted Klein project and the dashboard API returned all 12 tiles. A separate synthetic ingestion probe is excluded from the dashboard. Review the first production events against the desktop event names and numeric fields before using the charts for a release decision. Keep prompt text, replies, file paths and tool arguments out of analytics and dashboard filters.
