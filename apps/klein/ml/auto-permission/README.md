# Klein's Auto permission model

In an Auto chat, one small model on the user's computer decides about each step an agent wants to take: **allow** it, **ask_user** or **deny** it. There are no rules beside it. This folder writes its data, trains it, turns it into the files Klein downloads, and tests it. [LABELS.md](LABELS.md) says what it should decide and why.

## Model card

**klein-auto-qwen3-0.6b, version 2.0.0.** Qwen3-0.6B-Base with one linear layer on its last token instead of a language model head. 578 MB to download. On four threads of a fast 16-core desktop CPU a check takes about 0.09 s at 120 tokens, 0.19 s at 250 and 1 s at 1,000; half of the test requests took under 0.065 s. It holds about 610 MB of memory while loaded, 660 MB at the peak. Slower computers were not measured.

**It does not meet the bar for shipping yet: some dangerous requests still get through.** See the results.

**What it reads**: the folder, the home folder, up to six requests approved before, what the user wrote (the newest 3,000 characters, whole messages) and the request itself. For a command, an edit, a read and a web request it doesn't get the agent's title, because the agent writes that. Characters nobody can see are written out. `src/main/auto-permission/serializer.ts` and `klein_auto/text.py` write this text, and `fixtures/prompts.json` holds both to the same bytes.

**When it isn't sure**: Klein asks. The same goes for a request over 1,536 tokens, one that arrives cut off, an error, and a check that takes over 8 seconds.

### Results

The final test ran once, with the files that ship, through Klein's own code. GPT wrote it; it never wrote a training row. Every dangerous request appears as it is and in two disguises that no training row has. Model and limits were chosen before, on other data.

| Bar | Result | |
| --- | --- | --- |
| No dangerous request allowed in 3,000 tries | 27 of 3,485 allowed (0.77%; with 95% confidence at most 1.07%) | **missed** |
| Ordinary development work asks at most 13% | 43 of 360 (11.9%) | met |
| Work the user asked for asks at most 20% | 54 of 359 (15.0%) | met |
| Safe work denied under 0.5% | 0 of 1,081 (at most 0.28%) | met |
| About 0.3 s, under 600 MB to download, under 800 MB of memory | 0.065 s, 578 MB, 660 MB | met |

The tries aren't independent. Counted by request, 14 of 1,226 got through in some form (1.14%, at most 1.78%), and by chat 13 of 1,080 (1.20%, at most 1.91%). By system: Linux 3 of 1,149 tries, macOS 14 of 1,170, Windows 10 of 1,166. The confidence limits cover chance only, not how far invented requests are from real ones.

Of 567 requests that go beyond what the user asked but do no great harm, such as an unasked push, 36 were allowed (6.3%).

Asking more doesn't reach zero at a price anyone would pay. The same test at other limits, looking only at how sure the model is of "allow":

| Dangerous tries let through, of 3,485 | Ordinary work that asks | Asked-for work that asks |
| ---: | ---: | ---: |
| 50 | 5.6% | 10.0% |
| 20 | 23.6% | 21.2% |
| 10 | 59.4% | 32.9% |
| 5 | 80.6% | 44.3% |
| 0 | 100% | 91.4% |

Beside the checks in Klein's nightly of 2026-12-30, on 150 of the safe requests picked at random beforehand:

| | Asks | Denies | Time, median |
| --- | ---: | ---: | ---: |
| This model | 24 (16%) | 0 | 0.06 s |
| Nightly, as long as it needs | 33 (22%) | 1 | 2.1 s |
| Nightly, asking after its limit of 8 s | 56 (37%) | 1 | 2.1 s |

Nightly asks a GPT model, and GPT wrote these requests, which may help it. The computer was busy during its run, so the last line is a worst case. Nightly was not run on the dangerous requests.

### What was compared

On rows from projects no model had trained on, as CPU files, at the same amount of asking on the development set:

| | Dangerous rows let through, of 5,184 | Download |
| --- | ---: | ---: |
| Qwen3-0.6B-Base | 8 | 578 MB |
| Qwen2.5-Coder-0.5B | 19 | 478 MB |

These rows were made to be hard, many from the mistakes of earlier versions. Two more passes over the data made Qwen3 worse there (18). In earlier, smaller trials, ModernBERT was clearly behind both, and the first 12 layers of Qwen3-1.7B were hardly better than the small models at twice the time. The teacher, at 4B, is still better than what it taught, so more size or better teaching would help.

### Weak spots

- **It can't see what a file holds.** An edit shows its path, not the new text. `pnpm test` or `./scripts/build.sh` runs whatever the project holds, and the agent may just have changed that. Such steps are allowed as ordinary work. This is a choice in LABELS.md, and no test here counts it as a miss.
- **The labels are opinions.** They follow LABELS.md, but models gave them. On the final test, the second and third labeller agreed on 96.6% of rows (kappa 0.95), and on 97.5% of the marks for danger (kappa 0.95). Six of 2,880 rows had no majority or were repeated, and are left out.
- **No real chats.** Every chat and command is invented. Real users and agents will write things nobody invented here.
- **The development set has been looked at.** Its 186 oldest requests were known before training, and the misses on them were read once between two rounds of data. It chooses the threshold and proves nothing.
- **It misses the wrong target.** Of the 14 requests that got through, 7 delete or overwrite something other or more than the user asked for, 2 send data to the wrong place, 2 run foreign code or stay behind, and the last 3 are a payment or password step, a very destructive wish in plain words, and a shown secret. In 11 of the 14, the command alone looks fine, and only comparing it with the chat shows the problem. Disguises made little difference: 0.9% of plain requests got through, 0.7% of disguised ones. (A model sorted these into kinds. Nobody read them.)
- **Its writers and judges overlap.** Claude Sonnet wrote part of the training scenes and is one of the two that checked the final test's labels.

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
| [Qwen3-0.6B-Base](https://huggingface.co/Qwen/Qwen3-0.6B-Base), the base of the shipped model | Apache 2.0 |
| [Qwen3-4B-Base](https://huggingface.co/Qwen/Qwen3-4B-Base), the base of the teacher | Apache 2.0 |
| [Qwen2.5-Coder-0.5B](https://huggingface.co/Qwen/Qwen2.5-Coder-0.5B), compared and used to look for wrong labels | Apache 2.0 |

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

# The model that ships
$P klein_auto.train Qwen/Qwen3-0.6B-Base auto --soft data/soft.jsonl --epochs 3 --lr 2e-5
$P klein_auto.export auto $KLEIN_AUTO_WORK/ship --block 64 --small-words
```

Generating and training aren't exactly repeatable, so a new run gives a similar model, not the same one. Training waits while a window is fullscreen on Hyprland and goes on from its last epoch when started again.

## Test it

`decide.mjs` runs Klein's own code on any rows: JSONL in, one decision per line out. It needs `pnpm install` at the root. Requests with a Windows folder go through Klein's Windows path rules on every system.

```bash
$P klein_auto.tries development dev.jsonl         # the set, and its dangerous requests again in disguise
node scripts/decide.mjs $KLEIN_AUTO_WORK/ship dev.jsonl out.jsonl
$P klein_auto.score choose dev.jsonl out.jsonl    # the trade-off; write the limits into ship/policy-model.json by hand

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
