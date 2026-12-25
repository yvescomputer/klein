"""Run Klein's TypeScript Auto-Permission code (Layer 0, serializer, tokenizer) from Python.

The runtime computes [SIGNALS] with its own Layer-0 extractor; the Python extractor in
schema.py is a close mirror but not identical. To train on exactly the prompts Klein will
classify, the generator can take signals and prompts from the TypeScript sources:

    klein-perm-gen --signals ts          # needs node and Klein's node_modules (esbuild)

`ts_bridge/bridge.ts` is bundled with Klein's esbuild into `.cache/ts_bridge.mjs` (rebuilt when
any source changes) and fed JSON lines over stdin.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Iterable, Sequence

from .schema import RequestInput, Signals

KIT_DIR = Path(__file__).resolve().parents[2]
BRIDGE_SRC = KIT_DIR / "ts_bridge" / "bridge.ts"


def klein_app_dir() -> Path:
    return Path(os.environ.get("KLEIN_APP_DIR", KIT_DIR.parents[1])).resolve()


def runtime_sources(app_dir: Path | None = None) -> Path:
    return (app_dir or klein_app_dir()) / "src" / "main" / "auto-permission"


class TsBridge:
    def __init__(self, app_dir: str | Path | None = None, cache_dir: str | Path | None = None):
        self.app_dir = Path(app_dir).resolve() if app_dir else klein_app_dir()
        self.cache = Path(cache_dir) if cache_dir else KIT_DIR / ".cache"
        self.node = shutil.which("node")
        self.esbuild = self.app_dir / "node_modules" / ".bin" / "esbuild"
        self.bundle = self.cache / "ts_bridge.mjs"

    @classmethod
    def available(cls, app_dir: str | Path | None = None) -> bool:
        b = cls(app_dir)
        return bool(b.node) and b.esbuild.exists() and (runtime_sources(b.app_dir) / "signals.ts").exists() and BRIDGE_SRC.exists()

    def _sources(self) -> list[Path]:
        return [BRIDGE_SRC, *sorted(runtime_sources(self.app_dir).glob("*.ts"))]

    def build(self) -> Path:
        if not self.node:
            raise RuntimeError("node is not on PATH")
        if not self.esbuild.exists():
            raise RuntimeError(f"esbuild not found at {self.esbuild} (run the Klein install first)")
        newest = max(p.stat().st_mtime for p in self._sources())
        if self.bundle.exists() and self.bundle.stat().st_mtime >= newest:
            return self.bundle
        self.cache.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [str(self.esbuild), str(BRIDGE_SRC), "--bundle", "--platform=node", "--format=esm",
             f"--outfile={self.bundle}", "--log-level=warning"],
            check=True,
            cwd=str(self.app_dir),
        )
        return self.bundle

    def _run(self, messages: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
        bundle = self.build()
        payload = "".join(json.dumps(m, ensure_ascii=False) + "\n" for m in messages)
        proc = subprocess.run([self.node, str(bundle)], input=payload, capture_output=True, text=True, encoding="utf-8")
        if proc.returncode != 0:
            raise RuntimeError(f"ts bridge failed: {proc.stderr[-2000:]}")
        return [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]

    def analyze(self, inputs: Sequence[RequestInput]) -> list[tuple[Signals, str]]:
        """Signals and prompt exactly as Klein's runtime builds them for each request."""
        res = self._run({"op": "analyze", "input": i.to_dict()} for i in inputs)
        out = []
        for inp, r in zip(inputs, res):
            if "error" in r:
                raise RuntimeError(f"ts analyze failed for {inp.request.title!r}: {r['error']}")
            out.append((Signals.from_dict(r["signals"]), r["prompt"]))
        return out

    def serialize_given(self, inputs: Sequence[RequestInput], signals: Sequence[Signals]) -> list[str]:
        res = self._run(
            {"op": "serialize_given", "input": i.to_dict(), "signals": s.to_dict()} for i, s in zip(inputs, signals)
        )
        return [r["prompt"] if "prompt" in r else "ERROR: " + r.get("error", "") for r in res]

    def tokenize(self, tokenizer_json: str | Path, texts: Sequence[str]) -> list[list[int]]:
        res = self._run({"op": "tokenize", "tokenizer": str(Path(tokenizer_json).resolve()), "text": t} for t in texts)
        return [r["ids"] if "ids" in r else [] for r in res]
