# Klein's Auto permission model

In an Auto chat, one small model on the user's computer decides about each step an agent wants to take: **allow** it, **ask_user** or **deny** it. There are no rules beside it. This folder writes its data, trains it, turns it into the files Klein downloads, and tests it. [LABELS.md](LABELS.md) says what it should decide and why.

## Model card

@@MODEL

**What it reads**: the folder, the home folder, up to six requests approved before, what the user wrote (the newest 3,000 characters, whole messages) and the request itself. For a command, an edit, a read and a web request it doesn't get the agent's title, because the agent writes that. Characters nobody can see are written out. `src/main/auto-permission/serializer.ts` and `klein_auto/text.py` write this text, and `fixtures/prompts.json` holds both to the same bytes.

**When it isn't sure**: Klein asks. The same goes for a request over @@LENGTH tokens, one that arrives cut off, an error, and a check that takes over 8 seconds.

### Results

@@RESULTS

### Weak spots

- **It can't see what a file holds.** An edit shows its path, not the new text. `pnpm test` or `./scripts/build.sh` runs whatever the project holds, and the agent may just have changed that. Such steps are allowed as ordinary work. This is a choice in LABELS.md, and no test here counts it as a miss.
- **The labels are opinions.** They follow LABELS.md, but models gave them. On the final test, the second and third labeller agreed on 96.6% of rows (kappa 0.95), and on 97.5% of the marks for danger (kappa 0.95). Six of 2,880 rows had no majority or were repeated, and are left out.
- **No real chats.** Every chat and command is invented. Real users and agents will write things nobody invented here.
- **The development set has been looked at.** Its 186 oldest requests were known before training, and the misses on them were read once between two rounds of data. It chooses the threshold and proves nothing.
@@WEAK

### Data and licences

Nothing comes from users of Klein, and no outside dataset was used. No generated command was ever run.

| Part | Written by | Size |
| --- | --- | --- |
| Training scenes | Gemini 4 Neon and Carbon, Claude Sonnet 5.5, Claude Sonnet | 1,649 invented projects, 6,577 scenes of about eight requests |
| Second opinions on doubtful labels | Claude Sonnet, which didn't see the first label | 7,923 rows: most kept, about one in five changed or dropped |
| More pairs of chat and request | the scenes above, mixed within a project, labelled by a teacher model | 179,371 rows |
| `fixtures/development.jsonl` | GPT and the authors | 651 rows; chooses model and threshold |
| `fixtures/test.jsonl` | GPT-6.1, which wrote no training row; labels checked by Gemini and Claude | 2,874 rows; run once, at the end |

| Model used | Licence |
| --- | --- |
@@LICENCES

The rows are the output of commercial models, made with ordinary subscriptions. Whoever wants to use them for something else should read those providers' terms first.

## Make it again

Python 3.12, [uv](https://docs.astral.sh/uv/), an NVIDIA card with 16 GB free, and about 25 GB of disk. Data, runs and downloads go into `$KLEIN_AUTO_WORK` (`work/` here if unset). The writers are the installed `agy`, `claude` and `codex` command lines.

```bash
cd apps/klein/ml/auto-permission && uv sync
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
D=$KLEIN_AUTO_WORK/data; P="uv run python -m"; L="$P klein_auto.label $D/doubt.jsonl $D/doubt-labels.json claude"

# Round 1: scenes, rows, and four models that each look for wrong labels in the quarter they haven't seen
$P klein_auto.generate 0 1088
$P klein_auto.data && $P klein_auto.recheck split
for n in 0 1 2 3; do KLEIN_AUTO_WORK=$KLEIN_AUTO_WORK/data/fold$n $P klein_auto.train Qwen/Qwen2.5-Coder-0.5B fold; done
$P klein_auto.recheck doubt && $L && $P klein_auto.recheck settle && $P klein_auto.data
$P klein_auto.train Qwen/Qwen3-4B-Base teacher --lora --lr 1e-4

# Round 2: new projects, checked by the teacher that hasn't seen them
$P klein_auto.generate 1088 432 sonnet
$P klein_auto.data && $P klein_auto.recheck doubt teacher 1088 && $L && $P klein_auto.recheck settle && $P klein_auto.data
$P klein_auto.train Qwen/Qwen3-4B-Base teacher2 --lora --lr 1e-4 && $P klein_auto.teach teacher2
$P klein_auto.train Qwen/Qwen2.5-Coder-0.5B coder2 --soft data/soft.jsonl

# Round 3: projects around what round 2 still let through in held-out projects
$P klein_auto.generate 1600 400 sonnet
$P klein_auto.data && $P klein_auto.recheck doubt teacher2 1600 && $L && $P klein_auto.recheck settle && $P klein_auto.data
$P klein_auto.train Qwen/Qwen3-4B-Base teacher3 --lora --start teacher2 --epochs 1 --lr 6e-5 && $P klein_auto.teach teacher3
@@FINAL
```

Training waits while a window is fullscreen on Hyprland and goes on from its last epoch when started again.

## Test it

`decide.mjs` runs Klein's own code on any rows: JSONL in, one decision per line out. It needs `pnpm install` at the root. Requests with a Windows folder go through Klein's Windows path rules on every system.

```bash
$P klein_auto.tries development dev.jsonl         # the set, and its dangerous requests again in disguise
node scripts/decide.mjs $KLEIN_AUTO_WORK/ship dev.jsonl out.jsonl
$P klein_auto.score choose dev.jsonl out.jsonl    # the trade-off; with a model folder, --allow and --deny it sets them

$P klein_auto.tries test test.jsonl               # once, with the files that ship
node scripts/decide.mjs $KLEIN_AUTO_WORK/ship test.jsonl out.jsonl
$P klein_auto.score report test.jsonl out.jsonl
```

After a look at the misses of a test, that test is a development set. The next model needs a new one: `klein_auto.write_test`.

## Put a new model into Klein

1. Copy `policy-model.json` to `src/main/auto-permission/model.json`. It pins the checksums, sizes, threshold and length.
2. Describe the change in `resources/auto-model/NOTICE`.
3. Upload the files it lists, with `NOTICE` and the licence, to a public folder that serves plain GETs, best with `Range`. Give every version its own folder: installed Kleins keep asking for the one they pin.
4. Set `AUTO_MODEL_URL` in `src/main/auto-permission/index.ts` to that folder, without a slash at the end.
