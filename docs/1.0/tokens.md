# Reading Klein token metrics

Klein measures a top-level turn from the normalized usage on its final result. Use one `TokenAccounting` instance per live provider session. Pass the final usage once to `finish`, even when usage is missing. A failed active turn without a result counts as a gap. Exclude queue cancellations, history replay, subagent events and intermediate stream updates. Treat reattaching or starting measurement in an existing session as a resume.

The accounting code reads seven numeric properties. It ignores other properties and never inspects text, native provider payloads, or model identifiers.

| Property | Interpretation |
| --- | --- |
| `input_tokens`, `output_tokens` | Input and output as counted by the provider adapter |
| `cached_input_tokens` | Cache reads, which some providers already include in input |
| `reasoning_tokens` | Reasoning, which some providers already include in output |
| `cost_usd` | Provider-reported USD estimate where available |
| `context_used`, `context_window` | Latest context occupancy and capacity in tokens, which can decrease after compaction or model changes |

## Provider differences

| Provider | How Klein calculates usage |
| --- | --- |
| Codex | Takes changes in thread totals. Context occupancy comes from the latest request. Cached input and reasoning overlap with input and output. |
| Claude | Uses the CLI result for each turn. Fresh input and cache reads are separate. The cost comes from the result's `total_cost_usd` and can include auxiliary models. |
| Cursor | Uses the terminal CLI result for each turn. The adapter reports cache reads separately from fresh input. |
| Pi | Takes changes in the adapter's running sums across assistant messages. A resumed session can include prior statistics. The context gauge may include cache writes. |
| OpenCode | Takes changes in the adapter's aggregate of the latest snapshot for each root assistant message. Child sessions are excluded. |
| Antigravity | Takes changes in running totals across prompt responses, including steering. The adapter includes cached input in input and thinking in output. USD cost comes from session usage updates. |

## Aggregation and gaps

Sum each counter separately by provider. Avoid adding cached input and reasoning to other totals. Use the latest value or a distribution for context measurements. Compare coverage alongside totals by counting turns that actually supplied each field. The figures are estimates for product analysis and can differ from invoices.

For running counters, only a fresh session starts at zero. The first measurement after a resume or a gap sets a new baseline independently for each field. An unchanged counter yields zero. Downward corrections yield no value until the counter catches up to its previous maximum. A counter that restarts in the same session can therefore cause an undercount. Missing fields remain absent.

The focused test can be run from `apps/klein` with `pnpm exec vitest run test/token-accounting.test.ts`.
