// Vitest over the window's own tests, with what they call of the ported modules written down. `record.mjs` runs it.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { KLEIN, MODEL } from "./bundle.mjs";

const WRAPPED = "\0recorded:";
const recorder = join(MODEL, "tools/recorder.mjs");
const targets = new Set(process.env.KLEIN_RECORD_MODULES.split(",").map((name) => join(KLEIN, "src", name)));

const plugin = {
  name: "klein-recorded",
  enforce: "pre",
  async resolveId(source, importer) {
    if (importer === undefined || importer.startsWith(WRAPPED) || !importer.startsWith(join(KLEIN, "test/"))) return null;
    const found = await this.resolve(source, importer, { skipSelf: true });
    return found !== null && targets.has(found.id) ? `${WRAPPED}${found.id}.mjs` : null;
  },
  load(id) {
    if (!id.startsWith(WRAPPED)) return null;
    const real = id.slice(WRAPPED.length, -".mjs".length);
    const name = relative(join(KLEIN, "src"), real).replace(/^renderer\//, "").replace(/\.tsx?$/, "");
    const exported = [...readFileSync(real, "utf8").matchAll(/^export (?:function|const) (\w+)/gm)].map((match) => match[1]);
    return [
      `import { rec } from ${JSON.stringify(recorder)};`,
      `import * as real from ${JSON.stringify(real)};`,
      `export * from ${JSON.stringify(real)};`,
      ...exported.map((fn) => `export const ${fn} = rec(${JSON.stringify(`${name}.${fn}`)}, real.${fn});`),
    ].join("\n");
  },
};

export default {
  root: KLEIN,
  cacheDir: process.env.KLEIN_RECORDED_CACHE,
  plugins: [plugin],
  server: { fs: { strict: false } },
  test: { exclude: ["**/node_modules/**", "test/gui/**"], testTimeout: 20_000 },
};
