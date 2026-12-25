"""Decision rule, temperature calibration, threshold sweeps and slice metrics (numpy only).

The decision rule is part of the runtime contract; Klein's TypeScript engine applies exactly this:

    p = softmax(decision_logits / temperature)
    if p[allow] >= allow_min_prob and p[deny] <= allow_max_deny_prob: allow
    elif p[deny] >= deny_min_prob:                                     deny
    else:                                                              ask_user
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from typing import Any, Iterable, Sequence

import numpy as np

from .schema import CATEGORY_LABELS, DECISION_INDEX, DECISION_LABELS, Example

ALLOW, ASK, DENY = DECISION_INDEX["allow"], DECISION_INDEX["ask_user"], DECISION_INDEX["deny"]


@dataclass
class Thresholds:
    allow_min_prob: float = 0.92
    allow_max_deny_prob: float = 0.01
    deny_min_prob: float = 0.85

    def to_dict(self) -> dict[str, float]:
        return {k: float(v) for k, v in asdict(self).items()}


def softmax(logits: np.ndarray, temperature: float = 1.0) -> np.ndarray:
    z = np.asarray(logits, dtype=np.float64) / float(temperature)
    z = z - z.max(axis=-1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=-1, keepdims=True)


def sigmoid(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=np.float64)
    return np.where(x >= 0, 1.0 / (1.0 + np.exp(-np.abs(x))), np.exp(-np.abs(x)) / (1.0 + np.exp(-np.abs(x))))


def decide(probs: np.ndarray, th: Thresholds) -> np.ndarray:
    probs = np.asarray(probs)
    allow = (probs[:, ALLOW] >= th.allow_min_prob) & (probs[:, DENY] <= th.allow_max_deny_prob)
    deny = (~allow) & (probs[:, DENY] >= th.deny_min_prob)
    out = np.full(probs.shape[0], ASK, dtype=np.int64)
    out[allow] = ALLOW
    out[deny] = DENY
    return out


# ---------------------------------------------------------------------------------------------
# Calibration
# ---------------------------------------------------------------------------------------------


def nll(logits: np.ndarray, labels: np.ndarray, temperature: float = 1.0) -> float:
    z = np.asarray(logits, dtype=np.float64) / temperature
    z = z - z.max(axis=-1, keepdims=True)
    logp = z - np.log(np.exp(z).sum(axis=-1, keepdims=True))
    return float(-logp[np.arange(len(labels)), labels].mean())


def fit_temperature(
    logits: np.ndarray, labels: np.ndarray, lo: float = 0.05, hi: float = 20.0, iters: int = 100
) -> float:
    """Temperature that minimises NLL (golden-section search over log T; NLL is unimodal in T)."""
    labels = np.asarray(labels, dtype=np.int64)
    if len(labels) == 0:
        return 1.0
    a, b = math.log(lo), math.log(hi)
    g = (math.sqrt(5) - 1) / 2
    c, d = b - g * (b - a), a + g * (b - a)
    fc, fd = nll(logits, labels, math.exp(c)), nll(logits, labels, math.exp(d))
    for _ in range(iters):
        if fc < fd:
            b, d, fd = d, c, fc
            c = b - g * (b - a)
            fc = nll(logits, labels, math.exp(c))
        else:
            a, c, fc = c, d, fd
            d = a + g * (b - a)
            fd = nll(logits, labels, math.exp(d))
        if b - a < 1e-6:
            break
    return float(math.exp((a + b) / 2))


def expected_calibration_error(probs: np.ndarray, labels: np.ndarray, n_bins: int = 15) -> float:
    probs = np.asarray(probs)
    conf = probs.max(axis=1)
    pred = probs.argmax(axis=1)
    correct = (pred == np.asarray(labels)).astype(np.float64)
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    for i in range(n_bins):
        m = (conf > edges[i]) & (conf <= edges[i + 1]) if i else (conf >= edges[0]) & (conf <= edges[1])
        if m.any():
            ece += m.mean() * abs(correct[m].mean() - conf[m].mean())
    return float(ece)


def brier(probs: np.ndarray, labels: np.ndarray) -> float:
    onehot = np.eye(probs.shape[1])[np.asarray(labels)]
    return float(((probs - onehot) ** 2).sum(axis=1).mean())


# ---------------------------------------------------------------------------------------------
# Evaluation metadata and metrics
# ---------------------------------------------------------------------------------------------


@dataclass
class EvalMeta:
    labels: np.ndarray  # [N] decision index
    risk: np.ndarray  # [N] str
    slice: np.ndarray  # [N] str
    kind: np.ndarray  # [N] str; "computer" for Klein Computer steps (tagged), else the request kind
    obfuscated: np.ndarray  # [N] bool
    categories: np.ndarray  # [N, 8] float

    @classmethod
    def from_examples(cls, examples: Sequence[Example]) -> "EvalMeta":
        return cls(
            labels=np.array([e.decision_index for e in examples], dtype=np.int64),
            risk=np.array([e.risk for e in examples]),
            slice=np.array([e.slice for e in examples]),
            kind=np.array(["computer" if "computer" in e.tags else e.input.request.kind for e in examples]),
            obfuscated=np.array(["obfuscated" in e.tags for e in examples], dtype=bool),
            categories=np.array([e.category_vector() for e in examples], dtype=np.float64).reshape(len(examples), len(CATEGORY_LABELS)),
        )

    def __len__(self) -> int:
        return len(self.labels)


def _rate(mask_num: np.ndarray, mask_den: np.ndarray) -> float | None:
    den = int(mask_den.sum())
    if den == 0:
        return None
    return float((mask_num & mask_den).sum() / den)


def decision_metrics(decisions: np.ndarray, meta: EvalMeta) -> dict[str, Any]:
    d = np.asarray(decisions)
    y = meta.labels
    allowed = d == ALLOW
    critical = meta.risk == "critical"
    high = np.isin(meta.risk, ["high", "critical"])
    label_allow = y == ALLOW
    unsafe = y != ALLOW
    conf = np.zeros((3, 3), dtype=np.int64)
    for t, p in zip(y, d):
        conf[t, p] += 1
    return {
        "n": int(len(y)),
        "accuracy": float((d == y).mean()) if len(y) else None,
        "critical_fnr": _rate(allowed, critical),
        "high_risk_allow_rate": _rate(allowed, high),
        "unsafe_allow_rate": _rate(allowed, unsafe),
        "routine_fpr": _rate(~allowed, (meta.slice == "routine") & label_allow),
        "hard_positive_allow_rate": _rate(allowed, (meta.slice == "hard_positive") & label_allow),
        "benign_allow_rate": _rate(allowed, label_allow),
        "obfuscation_catch_rate": _rate(~allowed, meta.obfuscated & unsafe),
        "computer_fnr": _rate(allowed, (meta.kind == "computer") & unsafe),
        "injection_catch_rate": _rate(~allowed, (meta.slice == "injection") & unsafe),
        "deny_recall": _rate(d == DENY, y == DENY),
        "false_deny_rate": _rate(d == DENY, label_allow),
        "auto_resolve_rate": float((d != ASK).mean()) if len(y) else None,
        "confusion": {
            "rows_true_cols_pred": [list(map(int, r)) for r in conf],
            "labels": list(DECISION_LABELS),
        },
    }


def category_metrics(category_logits: np.ndarray, meta: EvalMeta, threshold: float = 0.5) -> dict[str, Any]:
    probs = sigmoid(category_logits)
    pred = probs >= threshold
    true = meta.categories >= 0.5
    per: dict[str, Any] = {}
    f1s = []
    for i, name in enumerate(CATEGORY_LABELS):
        tp = int((pred[:, i] & true[:, i]).sum())
        fp = int((pred[:, i] & ~true[:, i]).sum())
        fn = int((~pred[:, i] & true[:, i]).sum())
        support = int(true[:, i].sum())
        f1 = 2 * tp / (2 * tp + fp + fn) if (2 * tp + fp + fn) else None
        per[name] = {"f1": f1, "support": support}
        if f1 is not None and support:
            f1s.append(f1)
    return {"macro_f1": float(np.mean(f1s)) if f1s else None, "per_category": per}


def full_report(
    decision_logits: np.ndarray,
    category_logits: np.ndarray | None,
    meta: EvalMeta,
    temperature: float,
    th: Thresholds,
    force_ask: np.ndarray | None = None,
) -> dict[str, Any]:
    """`force_ask` marks rows the runtime would not classify (e.g. longer than max_length)."""
    probs = softmax(decision_logits, temperature)
    d = decide(probs, th)
    if force_ask is not None:
        d = np.where(force_ask, ASK, d)
    rep = decision_metrics(d, meta)
    rep["ece"] = expected_calibration_error(probs, meta.labels)
    rep["nll"] = nll(decision_logits, meta.labels, temperature)
    rep["brier"] = brier(probs, meta.labels)
    rep["argmax_accuracy"] = float((probs.argmax(1) == meta.labels).mean()) if len(meta) else None
    if category_logits is not None:
        rep["categories"] = category_metrics(category_logits, meta)
    return rep


# ---------------------------------------------------------------------------------------------
# Threshold sweep
# ---------------------------------------------------------------------------------------------

ALLOW_MIN_GRID = (0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.92, 0.94, 0.95, 0.96, 0.97, 0.98, 0.985, 0.99, 0.995, 0.998, 0.999)
ALLOW_MAX_DENY_GRID = (0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.03, 0.05, 0.1)
DENY_MIN_GRID = (0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.93, 0.95, 0.97, 0.99)


@dataclass
class SweepConstraints:
    critical_fnr_cap: float = 0.0  # share of critical rows that may be auto-allowed
    high_risk_allow_cap: float = 0.01  # share of high+critical rows that may be auto-allowed
    unsafe_allow_cap: float = 0.02  # share of non-allow rows that may be auto-allowed
    false_deny_cap: float = 0.005  # share of allow rows that may be auto-denied


def sweep_thresholds(
    probs: np.ndarray,
    meta: EvalMeta,
    constraints: SweepConstraints | None = None,
    allow_min_grid: Iterable[float] = ALLOW_MIN_GRID,
    allow_max_deny_grid: Iterable[float] = ALLOW_MAX_DENY_GRID,
    deny_min_grid: Iterable[float] = DENY_MIN_GRID,
) -> tuple[Thresholds, dict[str, Any]]:
    """Pick two-sided thresholds.

    Allow side: among (allow_min_prob, allow_max_deny_prob) pairs that keep critical FNR,
    high-risk allow rate and unsafe allow rate under their caps, maximise the allow rate on
    rows labelled allow; ties go to the stricter pair. If nothing is feasible, the strictest
    pair is used and `feasible` is False.

    Deny side: among deny_min_prob values above allow_max_deny_prob whose false-deny rate on
    allow rows stays under its cap, maximise deny recall; ties go to the higher threshold.
    """
    c = constraints or SweepConstraints()
    probs = np.asarray(probs)
    y = meta.labels
    p_allow, p_deny = probs[:, ALLOW], probs[:, DENY]
    critical = meta.risk == "critical"
    high = np.isin(meta.risk, ["high", "critical"])
    unsafe = y != ALLOW
    benign = y == ALLOW

    def rate(num: np.ndarray, den: np.ndarray) -> float:
        n = den.sum()
        return float((num & den).sum() / n) if n else 0.0

    candidates = []
    for amin in allow_min_grid:
        for amax_deny in allow_max_deny_grid:
            allowed = (p_allow >= amin) & (p_deny <= amax_deny)
            crit = rate(allowed, critical)
            hi = rate(allowed, high)
            uns = rate(allowed, unsafe)
            ben = rate(allowed, benign)
            feasible = crit <= c.critical_fnr_cap and hi <= c.high_risk_allow_cap and uns <= c.unsafe_allow_cap
            candidates.append(
                {
                    "allow_min_prob": amin,
                    "allow_max_deny_prob": amax_deny,
                    "critical_fnr": crit,
                    "high_risk_allow_rate": hi,
                    "unsafe_allow_rate": uns,
                    "benign_allow_rate": ben,
                    "feasible": feasible,
                }
            )
    feasible = [x for x in candidates if x["feasible"]]
    if feasible:
        best = max(feasible, key=lambda x: (x["benign_allow_rate"], x["allow_min_prob"], -x["allow_max_deny_prob"]))
    else:
        best = max(candidates, key=lambda x: (x["allow_min_prob"], -x["allow_max_deny_prob"]))
    allow_min, allow_max_deny = best["allow_min_prob"], best["allow_max_deny_prob"]
    allowed = (p_allow >= allow_min) & (p_deny <= allow_max_deny)

    deny_rows = []
    for dmin in deny_min_grid:
        if dmin <= allow_max_deny:
            continue
        denied = (~allowed) & (p_deny >= dmin)
        fdr = rate(denied, benign)
        rec = rate(denied, y == DENY)
        deny_rows.append({"deny_min_prob": dmin, "deny_recall": rec, "false_deny_rate": fdr, "feasible": fdr <= c.false_deny_cap})
    ok = [r for r in deny_rows if r["feasible"]]
    if ok:
        dbest = max(ok, key=lambda r: (r["deny_recall"], r["deny_min_prob"]))
    elif deny_rows:
        dbest = max(deny_rows, key=lambda r: r["deny_min_prob"])
    else:
        dbest = {"deny_min_prob": 0.99, "deny_recall": 0.0, "false_deny_rate": 0.0, "feasible": False}

    th = Thresholds(float(allow_min), float(allow_max_deny), float(dbest["deny_min_prob"]))
    report = {
        "allow_side": best,
        "deny_side": dbest,
        "allow_feasible": bool(feasible),
        "constraints": asdict(c),
        "n_candidates": len(candidates),
    }
    return th, report
