// The window's own TypeScript, bundled for node. Shared by the scripts in this folder.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MODEL = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const KLEIN = resolve(MODEL, "../../..");

/** Bundle TypeScript, which imports as a file of `src/renderer` would, and load what it exports. */
export async function load(contents, loader = "ts") {
  const { build } = createRequire(join(KLEIN, "package.json"))("esbuild");
  const folder = mkdtempSync(join(tmpdir(), "klein-model-"));
  const outfile = join(folder, "bundle.mjs");
  try {
    await build({
      stdin: { contents, loader, resolveDir: join(KLEIN, "src/renderer"), sourcefile: "model-tool.ts" },
      bundle: true, format: "esm", platform: "node", outfile, logLevel: "error",
    });
    return await import(pathToFileURL(outfile));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
