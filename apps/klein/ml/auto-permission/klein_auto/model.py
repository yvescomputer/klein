"""The model: a small code decoder whose last token goes through one linear layer to allow, ask_user or deny."""

import json
from pathlib import Path

import numpy as np
import torch
from transformers import AutoConfig, AutoModel, AutoTokenizer

LORA = dict(r=32, lora_alpha=64, lora_dropout=0.05, target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"])


class AutoNet(torch.nn.Module):
    def __init__(self, base: str, lora: bool = False, pretrained: bool = True):
        super().__init__()
        if pretrained:
            self.body = AutoModel.from_pretrained(base, dtype=torch.bfloat16 if lora else torch.float32)
        else:
            self.body = AutoModel.from_config(AutoConfig.from_pretrained(base), dtype=torch.float32)
        self.body.config.use_cache = False
        self.head = torch.nn.Linear(self.body.config.hidden_size, 3)
        if lora:
            from peft import LoraConfig, get_peft_model

            self.body = get_peft_model(self.body, LoraConfig(**LORA))
            for parameter in self.body.parameters():
                if parameter.requires_grad:
                    parameter.data = parameter.data.float()

    def forward(self, input_ids, attention_mask):
        hidden = self.body(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        return self.head(hidden[torch.arange(len(hidden)), attention_mask.sum(1) - 1].float())


def trained_part(net: AutoNet, lora: bool) -> dict:
    return {name: value for name, value in net.state_dict().items() if not lora or "lora" in name or name.startswith("head.")}


def load(run: Path) -> tuple:
    """A finished run, ready to score on the GPU."""
    info = json.loads((run / "report.json").read_text())
    net = AutoNet(info["base"], info["lora"])
    left = net.load_state_dict(torch.load(run / "model.pt", map_location="cpu"), strict=False)
    assert not left.unexpected_keys and not [name for name in left.missing_keys if "lora" in name or name.startswith("head.")]
    assert info["lora"] or not left.missing_keys
    net.body.to(torch.bfloat16)
    return AutoTokenizer.from_pretrained(info["base"]), net.cuda().eval()


@torch.no_grad()
def probabilities(tokenizer, net, texts: list[str], tokens: int = 24000) -> np.ndarray:
    ids = tokenizer(texts, add_special_tokens=False)["input_ids"]
    order = sorted(range(len(ids)), key=lambda i: -len(ids[i]))
    out = np.zeros((len(ids), 3))
    start = 0
    while start < len(order):
        width = len(ids[order[start]])
        batch = order[start : start + max(1, min(128, tokens // width))]
        start += len(batch)
        inputs = torch.zeros((len(batch), width), dtype=torch.long)
        mask = torch.zeros_like(inputs)
        for row, i in enumerate(batch):
            inputs[row, : len(ids[i])] = torch.tensor(ids[i])
            mask[row, : len(ids[i])] = 1
        with torch.autocast("cuda", torch.bfloat16):
            out[batch] = net(inputs.cuda(), mask.cuda()).float().softmax(-1).cpu().numpy()
    return out
