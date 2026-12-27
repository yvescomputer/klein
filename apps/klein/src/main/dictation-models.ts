import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const models = [
  {
    file: "ggml-small.en-q5_1.bin",
    source: "ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1",
    sha256: "bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30",
  },
  {
    file: "s1-mini-q4_k_m.gguf",
    source: "superwhisper/s1-mini-GGUF/resolve/34add00a48a2e5d24e5a4ee5405a99620a3a240c",
    sha256: "3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634",
  },
];

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// Packaging and source builds use the same pinned artifacts. Never expose a
// partial or unverified download to either native parser.
export async function prepareModels(dir: string, signal?: AbortSignal) {
  await mkdir(dir, { recursive: true });
  for (const { file, source, sha256 } of models) {
    const path = join(dir, file);
    if (await digest(path).catch(() => "") === sha256) continue;
    const temp = path + "." + randomUUID();
    try {
      const response = await fetch(`https://huggingface.co/${source}/${file}`, {
        signal: signal ?? AbortSignal.timeout(600_000),
      });
      if (!response.ok || !response.body) throw new Error(`Cannot download ${file} (${response.status})`);
      await pipeline(response.body, createWriteStream(temp, { flags: "wx" }), { signal });
      if (await digest(temp) !== sha256) throw new Error(`Checksum mismatch for ${file}`);
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  }
}

// electron-builder beforePack hook. Keep ordinary builds and CI offline.
export default async function beforePack() {
  await prepareModels(join(import.meta.dirname, "dictation-models"));
}
