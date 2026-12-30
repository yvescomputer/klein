// node scripts/decide.mjs <model folder> <requests.jsonl> <decisions.jsonl>
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const kit = dirname(dirname(fileURLToPath(import.meta.url)));
const { build } = createRequire(join(kit, "../../package.json"))("esbuild");
const args = process.argv.slice(2).map((path) => resolve(path));
if (args.length !== 3) throw new Error("Usage: node scripts/decide.mjs <model folder> <requests.jsonl> <decisions.jsonl>");
const [model, input, output] = args;

/** Klein picks its path rules by the system it runs on. This gives the files that read a request those of Windows. */
const windowsPaths = {
  name: "windows-paths",
  setup: ({ onResolve }) => onResolve({ filter: /^node:path$/ }, ({ importer }) =>
    /auto-permission[\\/](serializer|signals)\.ts$/.test(importer) ? { path: "node:path/win32", external: true } : undefined),
};
const lines = readFileSync(input, "utf8").split("\n").filter((line) => line.trim() !== "");
const isWindows = lines.map((line) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(JSON.parse(line).cwd));
// Below Klein's folder, so onnxruntime-node is found.
const work = mkdtempSync(join(kit, ".decide-"));
const decisions = new Array(lines.length);
const run = async (windows) => {
  const mine = lines.map((_, i) => i).filter((i) => isWindows[i] === windows);
  if (mine.length === 0) return;
  const file = (name) => join(work, `${windows ? "windows" : "posix"}${name}`);
  await build({ entryPoints: [join(kit, "ts_bridge/decide.ts")], outfile: file(".mjs"), bundle: true, platform: "node", format: "esm", external: ["onnxruntime-node"], plugins: windows ? [windowsPaths] : [] });
  writeFileSync(file(".in"), mine.map((i) => lines[i]).join("\n"));
  const code = await new Promise((done) => spawn(process.execPath, [file(".mjs"), model, file(".in"), file(".out")], { stdio: "inherit" }).on("exit", done));
  if (code !== 0) throw new Error(`The decider stopped with code ${code}`);
  readFileSync(file(".out"), "utf8").trim().split("\n").forEach((line, n) => { decisions[mine[n]] = line; });
};
try {
  await run(false);
  await run(true);
  writeFileSync(output, `${decisions.join("\n")}\n`);
} finally {
  rmSync(work, { recursive: true });
}
