"""python -m klein_auto.export <run> <folder>: a run as the CPU files Klein downloads.

Weights are 8 bits: the layers with one scale per --block values, the word table with one per word, or 4 bits with one per
32 values (--small-words). They go into a file of their own, which the system maps in instead of copying, so Klein holds
about half the memory.
"""

import argparse
import gc
import hashlib
import json
import shutil

import numpy as np
import onnx
import torch
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
from pathlib import Path
from transformers import AutoTokenizer

from .common import DECISIONS, WORK
from .model import AutoNet


class LastToken(torch.nn.Module):
    """One request at a time: no padding, so the last token is the last one."""

    def __init__(self, net: AutoNet):
        super().__init__()
        self.net = net

    def forward(self, input_ids, attention_mask):
        return self.net.head(self.net.body(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state[:, -1])


def shrink_word_table(model: onnx.ModelProto) -> None:
    graph = model.graph
    table = max((t for t in graph.initializer if t.data_type == TensorProto.FLOAT), key=lambda t: int(np.prod(t.dims)))
    users = [node for node in graph.node if table.name in node.input]
    assert len(users) == 1 and users[0].op_type == "Gather"
    lookup = users[0]
    values = numpy_helper.to_array(table)
    scale = np.maximum(np.abs(values).max(1, keepdims=True), 1e-8) / 127
    small, scales, out = table.name + "_int8", table.name + "_scale", lookup.output[0]
    graph.initializer.remove(table)
    graph.initializer.append(numpy_helper.from_array(np.clip(np.round(values / scale), -127, 127).astype(np.int8), small))
    graph.initializer.append(numpy_helper.from_array(scale.astype(np.float32), scales))
    at = list(graph.node).index(lookup)
    ids = lookup.input[1]
    graph.node.remove(lookup)
    for offset, node in enumerate(
        [
            helper.make_node("Gather", [small, ids], [out + "_int8"]),
            helper.make_node("Cast", [out + "_int8"], [out + "_float"], to=TensorProto.FLOAT),
            helper.make_node("Gather", [scales, ids], [out + "_scale"]),
            helper.make_node("Mul", [out + "_float", out + "_scale"], [out]),
        ]
    ):
        graph.node.insert(at + offset, node)


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("run")
    args.add_argument("folder", type=Path)
    args.add_argument("--bits", type=int, default=8)
    args.add_argument("--block", type=int, default=32)
    args.add_argument("--small-words", action="store_true")
    args = args.parse_args()
    run = WORK / "runs" / args.run
    info = json.loads((run / "report.json").read_text())
    shutil.rmtree(args.folder, ignore_errors=True)
    whole = args.folder / "whole"
    whole.mkdir(parents=True)
    net = AutoNet(info["base"], pretrained=False)
    net.body.set_attn_implementation("eager")
    net.load_state_dict({name: value.float() for name, value in torch.load(run / "model.pt", map_location="cpu").items()})
    sample = torch.randint(5, 1000, (1, 64))
    length = {1: "tokens"}
    torch.onnx.export(LastToken(net).eval(), (sample, torch.ones_like(sample)), str(whole / "model.onnx"), input_names=["input_ids", "attention_mask"], output_names=["decision_logits"], dynamic_axes={"input_ids": length, "attention_mask": length}, opset_version=17, dynamo=False)
    del net
    gc.collect()
    quantizer = MatMulNBitsQuantizer(onnx.load(whole / "model.onnx"), bits=args.bits, block_size=args.block, is_symmetric=True, accuracy_level=4)
    quantizer.process()
    model = quantizer.model.model
    if args.small_words:
        quantizer = MatMulNBitsQuantizer(model, bits=4, block_size=32, is_symmetric=True, op_types_to_quantize=("Gather",), quant_axes=(("Gather", 1),))
        quantizer.process()
        model = quantizer.model.model
        # The quantizer raises the version for 4 bits, but leaves the nodes as they are.
        next(entry for entry in model.opset_import if not entry.domain).version = 17
    else:
        shrink_word_table(model)
    onnx.save(model, args.folder / "model.onnx", save_as_external_data=True, all_tensors_to_one_file=True, location="model.weights", size_threshold=1024)
    shutil.rmtree(whole)
    AutoTokenizer.from_pretrained(info["base"]).backend_tokenizer.save(str(args.folder / "tokenizer.json"))
    names = ["model.onnx", "model.weights", "tokenizer.json"]
    manifest = {
        "version": "2.0.0",
        "model_id": "klein-auto-" + info["base"].split("/")[1].lower().removesuffix("-base"),
        "serializer_version": "2",
        "onnx_file": "model.onnx",
        "tokenizer_file": "tokenizer.json",
        "files": [{"name": name, "sha256": hashlib.sha256((args.folder / name).read_bytes()).hexdigest(), "bytes": (args.folder / name).stat().st_size} for name in names],
        "max_length": 1536,
        "temperature": 1,
        # Asks about everything until they are chosen by hand (klein_auto.score choose).
        "thresholds": {"allow_min_prob": 1, "allow_max_deny_prob": 0, "deny_min_prob": 1},
        "decision_labels": DECISIONS,
    }
    (args.folder / "policy-model.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{sum(file['bytes'] for file in manifest['files']) / 1e6:.0f} MB to download")


if __name__ == "__main__":
    main()
