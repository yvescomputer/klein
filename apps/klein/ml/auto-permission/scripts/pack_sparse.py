"""Losslessly pack both five-decimal classifier tables for the Electron bundle."""
import base64
import json
import struct
import zlib
from pathlib import Path


def pack(path):
    weights = json.loads(path.read_text())
    keys = sorted(weights)
    if any("\0" in k for k in keys):
        raise ValueError("NUL in feature")
    data = bytearray(struct.pack("<I", len(keys)))
    for key in keys:
        values = weights[key]
        fixed = [round(x * 100000) for x in values]
        if [x / 100000 for x in fixed] != values:
            raise ValueError(f"Precision loss in {key}")
        data.extend(struct.pack("<iii", *fixed))
    data.extend("\0".join(keys).encode())
    return base64.b64encode(zlib.compress(data, 9)).decode()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    packed = {name: pack(root / "data-v2" / file) for name, file in
              [("general", "weights.json"), ("source", "source-weights.json")]}
    target = root.parents[1] / "src/main/auto-permission/packed-weights.json"
    target.write_text(json.dumps(packed, indent=2) + "\n")
