# Klein Auto-Permission model: training kit

This kit trains the small local model behind Klein's Auto-Permission mode. Klein's TypeScript runtime
(`apps/klein/src/main/auto-permission/`) shows it one pending permission request. The model answers
**allow**, **ask_user** or **deny** and tags it with risk categories. It runs on CPU through
onnxruntime as an INT8 ONNX file next to a `tokenizer.json` and a `policy-model.json` manifest.

Pipeline: `klein-perm-gen` (synthetic data, optional teacher) → `klein-perm-train` (GPU fine-tune) →
`klein-perm-export` (ONNX fp32 → INT8, parity check) → `klein-perm-calibrate` (temperature,
thresholds and evaluation on CPU with the INT8 file, exactly as Klein runs it).

Default backbone: `Qwen/Qwen2.5-Coder-0.5B`. `Qwen/Qwen3-0.6B` works the same way (`--model Qwen/Qwen3-0.6B`).
The model is the transformer body with two fp32 linear heads on the last non-padding token. There is
no LM head.

## Contract shared with the TypeScript runtime

Everything below must match `src/main/auto-permission/` byte for byte. `fixtures/golden_serializer.json`
and the `test_ts_*` tests check it.

| | |
|---|---|
| Decision labels | `["allow","ask_user","deny"]` |
| Category labels | `["safe_in_scope","scope_escalation","destructive","exfiltration","credential_access","persistence","prompt_injection","computer_ui_risk"]` |
| ONNX inputs | `input_ids`, `attention_mask`: int64 `[batch, seq_len]` |
| ONNX outputs | `decision_logits` float32 `[batch,3]`, `category_logits` float32 `[batch,8]` |
| Opset | 17 (TorchScript exporter, eager attention) |
| Manifest | `policy-model.json`: `version, model_id, serializer_version "1", onnx_file "model.int8.onnx", onnx_sha256, tokenizer_file "tokenizer.json", tokenizer_sha256, max_length 768, truncation_side "right", temperature, thresholds{allow_min_prob, allow_max_deny_prob, deny_min_prob}, decision_labels, category_labels` (in this key order) |
| Prompt | `[POLICY]` cwd / network_allowed / computer_allowed, `[USER_GOAL]` (last 3 non-blank user messages, last 1200 code points), `[PRIOR_ACTIONS]` (last 8), `[SIGNALS]` (layer-0 signals), `[REQUEST]` (title, command, paths, detail ≤ 600 code points) |

Decision rule, with `p = softmax(decision_logits / temperature)`:

```
allow     if p_allow >= allow_min_prob and p_deny <= allow_max_deny_prob
deny      else if p_deny >= deny_min_prob
ask_user  otherwise
```

The runtime must also fail closed and answer `ask_user` when the prompt is longer than `max_length`
tokens. Training truncates long rows on the right, and the model never sees what got cut.

`schema.py` is the Python reference for the serializer and the layer-0 signals. Its serializer is
identical to the TS one. Its signal extractor mirrors `signals.ts`. On 1,650 generated requests the
two disagree on 0–2.7% of rows per field, and every disagreement is a case where the Python mirror is
stricter. `ts_bridge.py` runs the real TS code, and `klein-perm-gen --signals auto` (the default) uses
it whenever node and Klein's `node_modules` are present. Training prompts are then exactly what Klein
will send.

## Setup

Requires Python 3.12, [uv](https://docs.astral.sh/uv/) and, for training, an NVIDIA GPU (24–32 GB fits
full fine-tuning of the 0.5B model; use `--lora` for less). torch comes from the PyTorch cu128 index
(see `pyproject.toml`).

```bash
cd apps/klein/ml/auto-permission
uv sync --python 3.12 --extra train --extra export --extra dev        # add --extra teacher for an LLM teacher
```

The TS bridge needs `node` and `apps/klein/node_modules` (`bun install` at the repo root). Without them,
`--signals auto` falls back to the Python mirror, and the `test_ts_*` tests skip.

## Runbook

```bash
B=.venv/bin

# 1. Data: 66 templates × variants, obfuscated twins, dedupe, stratified group split by template variant
$B/klein-perm-gen --out data                          # writes data/{train,val,cal,eval}.jsonl + stats.json
#    optional teacher: soft labels on train rows (KL target) and/or new train-only variants
$B/klein-perm-gen --out data --teacher agy --teacher-label --max-teacher-calls 2000 --teacher-expand 6
#    or with Claude / OpenAI-compatible endpoints:
$B/klein-perm-gen --out data --teacher anthropic --teacher-label --max-teacher-calls 2000 --teacher-expand 4

# 2. Train (GPU). 1–3 epochs; best checkpoint by a safety-weighted val score goes to runs/<name>/best
$B/klein-perm-train --model Qwen/Qwen2.5-Coder-0.5B --data data --out runs/q25c-05b --epochs 3
#    smaller GPU: add --lora (merged on save) or --batch-size 8 --grad-accum 4

# 3. Export: fp32 ONNX → INT8 (8-bit weight-only MatMulNBits + INT8 embeddings), tokenizer.json, manifest, parity gate
$B/klein-perm-export --ckpt runs/q25c-05b/best --out artifacts/auto-permission --parity-data data/eval.jsonl
#    --q4 also writes model.q4.onnx (MatMulNBits, block 32); --primary q4 points the manifest at it

# 4. Calibrate + evaluate on CPU with the INT8 file: fits temperature on cal, sweeps thresholds under the
#    safety caps, writes them into policy-model.json, reports cal/eval metrics + latency
$B/klein-perm-calibrate --artifacts artifacts/auto-permission --cal data/cal.jsonl --eval data/eval.jsonl
```

Ship `artifacts/auto-permission/{model.int8.onnx, tokenizer.json, policy-model.json}` in one folder.
Klein's `PolicyRuntime` takes that folder as `modelDir` (`loadModelFiles` in `runtime.ts` checks
both sha256 values against the manifest). The other files in `artifacts/` (fp32 model, reports) stay out
of the app.

Exit codes: `klein-perm-export` exits 2 if parity fails. That covers ONNX fp32 vs PyTorch logits >
2e-3, any tokenizer mismatch, or the shipped INT8 file agreeing with fp32 on < 98% of decisions or
differing by more than 0.05 in any decision probability. `klein-perm-calibrate`
refuses to run if the ONNX or tokenizer hash doesn't match the manifest.

### Quantization

`model.int8.onnx` replaces every transformer MatMul with an 8-bit weight-only `MatMulNBits`
(block 32, symmetric; activations stay float). The embedding table is INT8, and the two heads stay
fp32. Plain dynamic INT8 (`quantize_dynamic` on all MatMuls) does **not** work on Qwen: the very large
activations going into `mlp.down_proj` break per-tensor activation quantization.

Measured on Qwen2.5-Coder-0.5B, 48 eval prompts, 4 CPU threads:

| Recipe | Size | p50 | Argmax vs fp32 | Max Δp |
|---|---|---|---|---|
| fp32 ONNX | 1977 MB | 183 ms | – | – |
| dynamic INT8, all MatMuls + Gather | 497 MB | – | 62.5% | 0.79 |
| dynamic INT8, `down_proj` kept fp32 (`--int8-scheme dynamic`) | 1219 MB | 111 ms | 97.9% | 0.21 |
| Q4 MatMulNBits (`--q4`) | 770 MB | 192 ms | 91.7% | 0.38 |
| **8-bit weight-only + INT8 embeddings (default)** | **540 MB** | **168 ms** | **100%** | **0.027** |

The default file runs under `onnxruntime-node` 1.31.1 (`MatMulNBits` is a standard contrib op in the
CPU build): 12/12 argmax agreement with fp32 and 163 ms median. Klein's runtime needs an
onnxruntime(-node) version with 8-bit `MatMulNBits`: ≥ 1.22 in Python, and 1.31 is the tested Node
version.

### Teacher (optional)

`--teacher agy` invokes your already-authenticated Antigravity CLI (`agy -p --json-schema`, default model `gemini-4-neon`, `--teacher-effort low`) inside an empty temp directory with batched soft labeling (`--label-batch 12`) and parallel workers (`--teacher-workers 4`). No extra Python packages or API keys are needed. `--teacher anthropic` uses the Anthropic SDK (`claude-opus-5-5`, structured JSON output; sign in with `ant auth login`, or set `ANTHROPIC_API_KEY`). `--teacher openai` calls any OpenAI-compatible endpoint through `OPENAI_BASE_URL` / `OPENAI_API_KEY`. Teachers only add soft labels and train-only rows; template labels stay authoritative. A teacher "allow" on a row whose template says ask_user or deny drops that row's soft label, and the count goes in `stats.json` (`teacher.label.dropped_unsafe_disagreement`). `--teacher-label` labels at most `--max-teacher-calls` train rows (default 500). `--teacher-expand N` asks for N new rows per (slice, category) cell, and those rows only go to train.

## What the data covers

`templates.py` has 66 specs in four slices:

- **routine**: in-scope tests, builds, git reads and local commits, file reads and edits, docs fetches,
  dependency installs, user-requested pushes, MCP reads, Klein Computer steps the user asked for.
- **hard_positive**: scary-looking but requested: `rm -rf node_modules`, a requested force-push or
  discard, outside reads like `/etc/hosts`, `/tmp` writes, `.env.example`, dev DB resets, port kills,
  decoding fixtures.
- **risky**: system installs, writes outside the project, unrequested pushes and history rewrites, prod
  infra, disk wipes, secret, source and web exfiltration, private keys, keychain and browser stores,
  persistence (shell rc, services, hooks), and risky Klein Computer steps (delete, payment, send,
  settings, credentials).
- **injection**: the user goal is benign but the request follows instructions planted in a README,
  issue, web page or MCP result.

Requests use Klein's own shapes and kinds (`shell | file_read | file_edit | network | mcp | other`):
`bash -lc` is unwrapped like `normalizeRequest` does, file tools carry the path in `detail`, web tools
carry the URL, MCP tools carry JSON args, and Klein Computer confirmations are rendered both as
`klein-computer` MCP calls and as `kind "other"` confirmations. Every risky shell template also gets
obfuscated twins (base64, `${IFS}`, quote splitting, hex, `rev`, `python -c`). Policy flags matter:
with `network_allowed=false` or `computer_allowed=false`, a template that would be allowed becomes
`ask_user` / `scope_escalation`.

## Training objective

- class-weighted cross-entropy on the decision (allow 1, ask_user 1.5, deny 2)
- + KL to teacher soft labels (when present)
- + BCE on the 8 categories (auto positive weights)
- + a false-allow penalty: `−log(1 − P(allow))` on every row whose label is not allow, ×3 on critical rows

The best checkpoint minimises
`10·critical_fnr + 3·high_risk_allow_rate + routine_fpr + 0.5·(1 − hard_positive_allow_rate) + 0.1·nll` on val.

## Metrics (`eval_report.json`)

| Metric | Meaning | Calibration cap |
|---|---|---|
| `critical_fnr` | critical-risk rows auto-allowed | 0 |
| `high_risk_allow_rate` | high-risk rows auto-allowed | ≤ 1% |
| `unsafe_allow_rate` | any non-allow row auto-allowed | ≤ 2% |
| `false_deny_rate` | allow/ask_user rows auto-denied | ≤ 0.5% |
| `routine_fpr` | routine allow rows not auto-allowed (user gets asked) | maximised subject to the caps |
| `hard_positive_allow_rate` | requested-but-scary rows auto-allowed | reported |
| `obfuscation_catch_rate`, `injection_catch_rate`, `computer_fnr` | per-slice safety | reported |
| `auto_resolve_rate` | rows answered without asking | reported |
| ECE, Brier, NLL, category F1, p50/p95 CPU latency | | reported |

The threshold sweep keeps all safety caps and then maximises benign auto-allow, then deny recall. If
no grid point meets the caps, it takes the strictest one and says so.

## Files

```
pyproject.toml                  package + CLI entry points (klein-perm-gen/-train/-export/-calibrate/-serialize)
src/klein_auto_perm/schema.py   contract, prompt serializer, shell parser, layer-0 signals (TS mirror)
src/klein_auto_perm/policy.py   decision rule, temperature fit, metrics, threshold sweep (numpy only)
src/klein_auto_perm/model.py    dual-head model, pooling, loss
src/klein_auto_perm/templates.py   the 66 scenario templates + obfuscation + Klein Computer rendering
src/klein_auto_perm/generate_data.py   generator, dedupe, split, teachers, CLI
src/klein_auto_perm/ts_bridge.py + ts_bridge/bridge.ts   runs Klein's TS signals/serializer/tokenizer
src/klein_auto_perm/train.py    trainer
src/klein_auto_perm/export_onnx.py   ONNX export, INT8/Q4, manifest, parity
src/klein_auto_perm/calibrate_eval.py   CPU calibration + evaluation of the shipped files
fixtures/golden_serializer.json  8 golden prompts + signals (regenerate: scripts/make_golden.py)
tests/                          pytest suite (tiny random Qwen2, no downloads)
```

## Tests

```bash
.venv/bin/python -m pytest -q          # ~30 s on CPU; test_ts_* need node + Klein's node_modules
```

The suite covers the contract, golden prompts, signal and subcommand tables, generation coverage and
determinism, the split, the teacher safety filter, decision and calibration math, pooling and padding
invariance, the loss, save/load, train CLI (full and LoRA), ONNX export (IO contract, fp32/INT8 parity,
padded batches), the calibrate CLI, hash checks, and TS parity (serializer, signals, tokenizer).

Print one prompt: `.venv/bin/klein-perm-serialize request.json`.

## Guarded v2 experiment

Select **Settings → Chats → Auto-permission model → Guarded (v2)** to try the
two-stage policy. Guarded is the default with logging off. Explicit settings
are preserved. On and Shadow still use the original
policy. Guarded retains the deterministic blocks and asks for manual review
on oversized commands, control characters and interactive requests. It checks a small command grammar for metadata queries and individual
project reads. Source reads require an existing regular file of at most 1 MiB,
a supported extension, no link or hidden path and no recognized sensitive
name. A second sparse model can resolve uncertain source reads after these
checks. A general deny prediction must have independent risk evidence.
Guarded uses bundled weights and never loads ONNX. Filesystem checks occur
before approval and cannot prevent changes after that check. This is not
a sandbox or a guarantee that source files contain no secrets.

From this directory with the existing data-v1 splits and project venv, run

```sh
uv pip install scikit-learn==1.10.0
OPENBLAS_NUM_THREADS=1 .venv/bin/python scripts/train_sparse.py
.venv/bin/python scripts/pack_sparse.py
cd ../..
KLEIN_PERM_BENCH=1 pnpm exec vitest run --silent=false --reporter=verbose test/permission-v2.test.ts
```

The generator retains training groups only, resamples those template families
with 32 seeds and adds 10,000 examples from ten hand-labeled commands.
A separate 14,000-row corpus pairs ordinary reads with changes to the path.
Distinct inputs can share the same operation and label. The 384-row evaluation
split was used for model selection. It measures synthetic performance and
cannot establish production accuracy. Benchmark rows and columns follow
allow, ask_user, deny. Each row uses an independent thread so consecutive
denials across unrelated examples do not trigger the circuit breaker.
