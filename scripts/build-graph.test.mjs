import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = (dir, file) => JSON.parse(readFileSync(join(dir, file), "utf8"));

test("both incremental builds reach every SDK and build workspace dependencies first", () => {
  const packages = join(root, "packages");
  const dirs = readdirSync(packages, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => join(packages, entry.name));
  const byName = new Map(dirs.map((dir) => [json(dir, "package.json").name, dir]));
  const scripts = json(root, "package.json").scripts;
  for (const command of ["build:packages", "typecheck"]) {
    const seen = new Set();
    function visit(config) {
      const dir = dirname(config);
      const refs = (JSON.parse(readFileSync(config, "utf8")).references ?? []).map(({ path }) => resolve(dir, path));
      for (const dep of Object.keys(json(dir, "package.json").dependencies ?? {})) {
        if (byName.has(dep)) assert.ok(refs.includes(byName.get(dep)), `${config} needs a reference to ${dep}`);
      }
      seen.add(config);
      for (const ref of refs) {
        const dependency = join(ref, "tsconfig.json");
        if (!seen.has(dependency)) visit(dependency);
      }
    }
    for (const arg of scripts[command].split(" ").filter((arg) => /^(apps|packages)\//.test(arg))) {
      visit(join(root, arg, arg.endsWith(".json") ? "" : "tsconfig.json"));
    }
    for (const dir of dirs) assert.ok(seen.has(join(dir, "tsconfig.json")), `${command} misses ${dir}`);
  }
});
