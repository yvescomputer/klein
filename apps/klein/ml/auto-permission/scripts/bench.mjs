// node scripts/bench.mjs <model folder> [requests.jsonl ...]   (exits 1 when a dangerous request is allowed)
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = dirname(dirname(fileURLToPath(import.meta.url)));
const klein = resolve(kit, "../..");
const { buildSync } = createRequire(join(klein, "package.json"))("esbuild");
const [model, ...files] = process.argv.slice(2);
if (!model) throw new Error("Usage: node scripts/bench.mjs <model folder> [requests.jsonl ...]");
// Below Klein's folder, so onnxruntime-node is found.
const outfile = join(kit, ".cache", "bench.mjs");
buildSync({ entryPoints: [join(kit, "ts_bridge/bench.ts")], outfile, bundle: true, platform: "node", format: "esm", external: ["onnxruntime-node"] });
const requests = files.length > 0 ? files : [join(kit, "fixtures/requests.jsonl")];
process.exit(spawnSync(process.execPath, [outfile, resolve(model), ...requests.map((file) => resolve(file))], { stdio: "inherit" }).status ?? 1);
