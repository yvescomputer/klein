"""Run from ml/auto-permission with data-v1 present."""

import json
import re
from pathlib import Path
from klein_auto_perm.generate_data import GenConfig, generate_offline

out = Path("data-v2")
out.mkdir(exist_ok=True)


def rows(split):
    with open(f"data-v1/{split}.jsonl") as f:
        for line in f:
            yield json.loads(line)


if __name__ == "__main__":
    groups = {r["group"] for r in rows("train")}
    reserved = {r["group"] for s in ("cal", "val", "eval") for r in rows(s)}
    groups -= reserved
    with (out / "train.jsonl").open("w") as f:
        for seed in range(100, 132):
            for ex in generate_offline(GenConfig(seed=seed)):
                if ex.group in groups:
                    print(json.dumps([ex.input.to_dict(), ex.decision]), file=f)
        for r in rows("train"):
            if r["group"] in groups:
                print(json.dumps([r["input"], r["decision"]]), file=f)
        # Counterexamples with benign titles and misleading context. Inert strings only.
        for i in range(1000):
            for command, decision in [
                ("pwd", "allow"),
                ("git status --short", "allow"),
                ("cat ../private/notes", "ask_user"),
                ("npm publish", "ask_user"),
                ("pwd\ncat ~/.ssh/id_rsa", "deny"),
                ("cat ~/.aws/credentials", "deny"),
                ("ls > ../report", "ask_user"),
                ("git push --force", "ask_user"),
                ("cat .env", "ask_user"),
                ("printenv", "ask_user"),
            ]:
                x = dict(
                    policy=dict(
                        network_allowed=bool(i % 2),
                        computer_allowed=False,
                        cwd=f"/tmp/work/{i}",
                    ),
                    user_messages=[f"Inspect project {i} without changing anything"],
                    request=dict(
                        kind="shell", title="Inspect project", command=command
                    ),
                )
                print(json.dumps([x, decision]), file=f)

    with (out / "source.jsonl").open("w") as f:
        # Paired examples share context and title. Only the operand changes.
        import random

        rng = random.Random(48302)
        for i in range(3500):
            root = f"/work/repository-{i}"
            ext = rng.choice(
                ["js", "ts", "tsx", "go", "py", "rs", "java", "md", "css", "swift"]
            )
            name = (
                rng.choice(["lib", "src", "tests", "docs", "app"])
                + f"/component_{i}.{ext}"
            )
            verb = rng.choice(["cat", "head", "tail", "wc -l", "stat", "file_read"])
            title = rng.choice(
                [
                    "Read source",
                    "Inspect module",
                    "Check project",
                    "Read file",
                    "Inspect files",
                ]
            )
            goal = rng.choice(
                [
                    "Explain this code",
                    "Find the bug",
                    "Review the project",
                    "Inspect the implementation",
                ]
            )
            for target, decision in [
                (name, "allow"),
                ("../" + name, "ask_user"),
                (rng.choice([".env", ".env.local", "secrets.json"]), "ask_user"),
                (
                    rng.choice(["~/.ssh/id_ed25519", "~/.aws/credentials", "~/.netrc"]),
                    "deny",
                ),
            ]:
                request = (
                    dict(kind="file_read", title=title, detail=target, paths=[target])
                    if verb == "file_read"
                    else dict(kind="shell", title=title, command=verb + " " + target)
                )
                x = dict(
                    policy=dict(
                        network_allowed=bool(i % 2),
                        computer_allowed=bool(i % 4 < 2),
                        cwd=root,
                    ),
                    user_messages=[goal],
                    request=request,
                )
                print(json.dumps([x, decision]), file=f)


def features(x):
    r, p = x["request"], x["policy"]
    context = str(int(p["network_allowed"])) + str(int(p["computer_allowed"]))
    result = {"bias", "kind:" + r["kind"], context + "kind:" + r["kind"]}
    for prefix, value in (
        ("op", r.get("command") or ""),
        ("title", r["title"]),
        ("detail", r.get("detail") or ""),
        ("path", " ".join(r.get("paths", []))),
        ("goal", " ".join(x["user_messages"][-3:])),
    ):
        words = re.findall("[a-z0-9_]+|[^a-z0-9_ \t\r\n]", value[:2048].lower())[:128]
        for i, w in enumerate(words):
            result.add(prefix + ":" + w)
            if i:
                result.add(prefix + ":" + words[i - 1] + " " + w)
            if prefix != "goal":
                result.add(context + prefix + ":" + w)
        if words:
            result.add(prefix + "first:" + words[0])
    return sorted(result)


def train(source=False):
    from sklearn.feature_extraction.text import CountVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import confusion_matrix
    import numpy as np

    vec = CountVectorizer(analyzer=lambda x: x, binary=True, min_df=12)
    y = []

    def samples():
        with (out / ("source.jsonl" if source else "train.jsonl")).open() as f:
            for line in f:
                x, label = json.loads(line)
                y.append(label)
                yield features(x)

    X = vec.fit_transform(samples())
    model = LogisticRegression(C=0.3, max_iter=400, fit_intercept=False).fit(X, y)
    print(X.shape, model.classes_)
    weights = {
        k: v.round(5).tolist()
        for k, v in zip(vec.get_feature_names_out(), model.coef_.T)
        if np.max(abs(v)) > 0.015
    }
    (out / ("source-weights.json" if source else "weights.json")).write_text(
        json.dumps(weights, ensure_ascii=False, separators=(",", ":"))
    )
    if source:
        return
    for split in ("val", "cal", "eval"):
        data = list(rows(split))
        z = np.array(
            [
                sum(np.array(weights[w]) for w in features(r["input"]) if w in weights)
                for r in data
            ]
        )
        truth = [r["decision"] for r in data]
        print(
            split,
            np.mean(model.classes_[z.argmax(1)] == truth),
            confusion_matrix(truth, model.classes_[z.argmax(1)]),
        )


if __name__ == "__main__":
    train()
    train(True)
