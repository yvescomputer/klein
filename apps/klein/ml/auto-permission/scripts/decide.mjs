// node scripts/decide.mjs <model folder> <requests.jsonl> <decisions.jsonl>
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = dirname(dirname(fileURLToPath(import.meta.url)));
const { buildSync } = createRequire(join(kit, "../../package.json"))("esbuild");
const args = process.argv.slice(2).map((path) => resolve(path));
if (args.length !== 3) throw new Error("Usage: node scripts/decide.mjs <model folder> <requests.jsonl> <decisions.jsonl>");
// Below Klein's folder, so onnxruntime-node is found.
const outfile = join(kit, ".cache", "decide.mjs");
buildSync({ entryPoints: [join(kit, "ts_bridge/decide.ts")], outfile, bundle: true, platform: "node", format: "esm", external: ["onnxruntime-node"] });
process.exit(spawnSync(process.execPath, [outfile, ...args], { stdio: "inherit" }).status ?? 1);
