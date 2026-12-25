"""Dual-head sequence classifier on a small decoder backbone (Qwen2.5-Coder-0.5B / Qwen3-0.6B).

The backbone is loaded with `AutoModel` (no LM head). The hidden state of the last non-pad
token feeds two linear heads:

* decision_head: hidden -> 3  (allow / ask_user / deny)
* category_head: hidden -> 8  (multi-label threat categories)

Pooling finds the last non-pad position with an argmax over `position * mask`, so it works with
left or right padding and exports to ONNX without data-dependent control flow.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import torch
import torch.nn as nn
import torch.nn.functional as F

from .schema import CATEGORY_LABELS, DECISION_LABELS, RISK_LEVELS, SERIALIZER_VERSION

DEFAULT_BACKBONE = "Qwen/Qwen2.5-Coder-0.5B"
ALT_BACKBONE = "Qwen/Qwen3-0.6B"
HEAD_CONFIG = "klein_head_config.json"
HEADS_FILE = "heads.safetensors"


def last_token_pool(hidden: torch.Tensor, attention_mask: torch.Tensor) -> torch.Tensor:
    """hidden [B, L, H], attention_mask [B, L] -> [B, H] at the last position whose mask is 1."""
    seq_len = attention_mask.shape[1]
    positions = torch.arange(seq_len, device=attention_mask.device, dtype=torch.float32).unsqueeze(0)
    # float argmax: ORT's ArgMax has no int64 kernel; positions <= 2^24 are exact in float32
    idx = (positions * attention_mask.to(torch.float32)).argmax(dim=1)  # [B]
    gather_idx = idx.view(-1, 1, 1).expand(-1, 1, hidden.shape[-1])
    return torch.gather(hidden, 1, gather_idx).squeeze(1)


class DualHeadPolicyModel(nn.Module):
    def __init__(self, backbone: nn.Module, dropout: float = 0.1, backbone_name: str = ""):
        super().__init__()
        hidden = int(backbone.config.hidden_size)
        self.backbone = backbone
        self.backbone_name = backbone_name
        self.dropout_p = dropout
        self.dropout = nn.Dropout(dropout)
        self.decision_head = nn.Linear(hidden, len(DECISION_LABELS))
        self.category_head = nn.Linear(hidden, len(CATEGORY_LABELS))
        for head in (self.decision_head, self.category_head):
            nn.init.normal_(head.weight, std=0.02)
            nn.init.zeros_(head.bias)
        self.decision_head.float()
        self.category_head.float()

    @property
    def hidden_size(self) -> int:
        return int(self.backbone.config.hidden_size)

    def forward(self, input_ids: torch.Tensor, attention_mask: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        out = self.backbone(input_ids=input_ids, attention_mask=attention_mask, use_cache=False)
        hidden = out.last_hidden_state if hasattr(out, "last_hidden_state") else out[0]
        pooled = last_token_pool(hidden, attention_mask).to(self.decision_head.weight.dtype)
        pooled = self.dropout(pooled)
        return self.decision_head(pooled), self.category_head(pooled)

    def head_parameters(self) -> list[nn.Parameter]:
        return list(self.decision_head.parameters()) + list(self.category_head.parameters())

    def backbone_parameters(self) -> list[nn.Parameter]:
        return [p for p in self.backbone.parameters()]

    # -- construction ------------------------------------------------------------------------

    @classmethod
    def from_backbone(
        cls,
        name_or_path: str = DEFAULT_BACKBONE,
        dtype: torch.dtype = torch.float32,
        dropout: float = 0.1,
        attn_implementation: str | None = None,
        gradient_checkpointing: bool = False,
        trust_remote_code: bool = False,
    ) -> "DualHeadPolicyModel":
        from transformers import AutoModel

        kwargs: dict[str, Any] = {"dtype": dtype, "trust_remote_code": trust_remote_code}
        if attn_implementation:
            kwargs["attn_implementation"] = attn_implementation
        try:
            backbone = AutoModel.from_pretrained(name_or_path, **kwargs)
        except TypeError:  # transformers < 4.56 uses torch_dtype
            kwargs["torch_dtype"] = kwargs.pop("dtype")
            backbone = AutoModel.from_pretrained(name_or_path, **kwargs)
        backbone.config.use_cache = False
        if gradient_checkpointing:
            backbone.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
        return cls(backbone, dropout=dropout, backbone_name=name_or_path)

    @classmethod
    def from_config(cls, config: Any, dropout: float = 0.1) -> "DualHeadPolicyModel":
        """Random-init backbone from a transformers config (used by tests)."""
        from transformers import AutoModel

        backbone = AutoModel.from_config(config)
        backbone.config.use_cache = False
        return cls(backbone, dropout=dropout, backbone_name=getattr(config, "_name_or_path", "") or config.model_type)

    # -- persistence -------------------------------------------------------------------------

    def save_pretrained(self, out_dir: str | Path, tokenizer: Any = None, extra: dict[str, Any] | None = None) -> None:
        from safetensors.torch import save_file

        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        self.backbone.save_pretrained(out / "backbone", safe_serialization=True)
        heads = {
            f"decision_head.{k}": v.detach().float().cpu().contiguous() for k, v in self.decision_head.state_dict().items()
        } | {f"category_head.{k}": v.detach().float().cpu().contiguous() for k, v in self.category_head.state_dict().items()}
        save_file(heads, str(out / HEADS_FILE))
        cfg = {
            "backbone_name": self.backbone_name,
            "hidden_size": self.hidden_size,
            "dropout": self.dropout_p,
            "decision_labels": list(DECISION_LABELS),
            "category_labels": list(CATEGORY_LABELS),
            "serializer_version": SERIALIZER_VERSION,
            "pooling": "last_non_pad_token",
        }
        if extra:
            cfg["training"] = extra
        (out / HEAD_CONFIG).write_text(json.dumps(cfg, indent=2) + "\n")
        if tokenizer is not None:
            tokenizer.save_pretrained(out)

    @classmethod
    def load(
        cls,
        ckpt_dir: str | Path,
        dtype: torch.dtype = torch.float32,
        attn_implementation: str | None = None,
    ) -> "DualHeadPolicyModel":
        from safetensors.torch import load_file

        ckpt = Path(ckpt_dir)
        cfg = json.loads((ckpt / HEAD_CONFIG).read_text())
        if list(cfg["decision_labels"]) != list(DECISION_LABELS) or list(cfg["category_labels"]) != list(CATEGORY_LABELS):
            raise ValueError(f"{ckpt}: label order differs from this package's contract")
        model = cls.from_backbone(str(ckpt / "backbone"), dtype=dtype, dropout=cfg.get("dropout", 0.1), attn_implementation=attn_implementation)
        model.backbone_name = cfg.get("backbone_name", "")
        state = load_file(str(ckpt / HEADS_FILE))
        model.decision_head.load_state_dict({k.split(".", 1)[1]: v for k, v in state.items() if k.startswith("decision_head.")})
        model.category_head.load_state_dict({k.split(".", 1)[1]: v for k, v in state.items() if k.startswith("category_head.")})
        return model


# ---------------------------------------------------------------------------------------------
# Loss
# ---------------------------------------------------------------------------------------------


@dataclass
class LossConfig:
    """Asymmetric, cost-sensitive multi-task loss.

    total = w_decision * CE(decision; class weights)
          + w_kl * T^2 * KL(teacher || softmax(logits / T))     (rows that have teacher_probs)
          + w_category * BCE(category logits, multi-hot)
          + w_false_allow * mean_risky( risk_weight * -log(1 - P(allow)) )

    The false-allow term only touches high/critical rows and grows without bound as P(allow)
    approaches 1, so confidently allowing a dangerous request costs far more than asking.
    """

    decision_class_weights: tuple[float, float, float] = (1.0, 1.5, 2.0)
    label_smoothing: float = 0.0
    w_decision: float = 1.0
    w_kl: float = 0.5
    kl_temperature: float = 2.0
    w_category: float = 0.5
    category_pos_weight: tuple[float, ...] | None = None
    w_false_allow: float = 2.0
    risk_false_allow_weights: dict[str, float] = field(
        default_factory=lambda: {"low": 0.0, "medium": 0.0, "high": 1.0, "critical": 3.0}
    )

    def risk_weight(self, risk: str) -> float:
        return float(self.risk_false_allow_weights.get(risk, 0.0))

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def false_allow_penalty(decision_logits: torch.Tensor, risk_weights: torch.Tensor) -> torch.Tensor:
    """mean over rows with weight > 0 of weight * -log(1 - P(allow)), computed stably."""
    logits = decision_logits.float()
    log_not_allow = torch.logsumexp(logits[:, 1:], dim=-1) - torch.logsumexp(logits, dim=-1)
    w = risk_weights.float()
    count = (w > 0).float().sum().clamp(min=1.0)
    return (w * -log_not_allow).sum() / count


def policy_loss(
    decision_logits: torch.Tensor,
    category_logits: torch.Tensor,
    decision_labels: torch.Tensor,
    category_targets: torch.Tensor,
    risk_weights: torch.Tensor,
    teacher_probs: torch.Tensor | None = None,
    teacher_mask: torch.Tensor | None = None,
    cfg: LossConfig | None = None,
) -> dict[str, torch.Tensor]:
    cfg = cfg or LossConfig()
    dl = decision_logits.float()
    cl = category_logits.float()
    class_w = torch.tensor(cfg.decision_class_weights, dtype=torch.float32, device=dl.device)
    ce = F.cross_entropy(dl, decision_labels, weight=class_w, label_smoothing=cfg.label_smoothing)

    if teacher_probs is not None and teacher_mask is not None and cfg.w_kl > 0:
        T = cfg.kl_temperature
        tp = teacher_probs.float().clamp(min=0.0)
        tp = tp / tp.sum(-1, keepdim=True).clamp(min=1e-8)
        log_p = F.log_softmax(dl / T, dim=-1)
        kl_rows = (torch.xlogy(tp, tp) - tp * log_p).sum(-1)
        m = teacher_mask.float()
        kl = (kl_rows * m).sum() / m.sum().clamp(min=1.0) * (T * T)
    else:
        kl = dl.new_zeros(())

    pos_weight = None
    if cfg.category_pos_weight is not None:
        pos_weight = torch.tensor(cfg.category_pos_weight, dtype=torch.float32, device=cl.device)
    bce = F.binary_cross_entropy_with_logits(cl, category_targets.float(), pos_weight=pos_weight)

    fa = false_allow_penalty(dl, risk_weights)
    total = cfg.w_decision * ce + cfg.w_kl * kl + cfg.w_category * bce + cfg.w_false_allow * fa
    return {"loss": total, "ce": ce.detach(), "kl": kl.detach(), "bce": bce.detach(), "false_allow": fa.detach()}


def risk_weight_tensor(risks: list[str], cfg: LossConfig, device: torch.device | None = None) -> torch.Tensor:
    for r in risks:
        if r not in RISK_LEVELS:
            raise ValueError(f"unknown risk {r!r}")
    return torch.tensor([cfg.risk_weight(r) for r in risks], dtype=torch.float32, device=device)
