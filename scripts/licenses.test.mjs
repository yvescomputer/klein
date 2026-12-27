import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inventory, render } from "./licenses.mjs";

test("the desktop build covers runtime dependencies, copied assets and supplemental notices", () => {
  const entries = inventory();
  const body = render(entries);
  for (const fragment of ["react@", "@klein-kit/core@", "electron@", "ws@", "@fontsource-variable/geist-mono@", "standard_fonts/LICENSE_FOXIT", "wasm/LICENSE_OPENJPEG", "onnxruntime-node@", "S1-mini", "Copyright 2026 Superwhisper", "OpenAI Whisper"]) {
    assert.ok(body.includes(fragment), fragment);
  }
  assert.doesNotMatch(body, /^(electron-builder@|vitest@)/m);
  assert.equal(body, render(new Map([...entries].reverse())));
});

test("missing dependencies and undeclared or unfamiliar licenses require review", (t) => {
  const root = mkdtempSync(join(tmpdir(), "klein-licenses-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, "apps", "klein");
  const lib = join(app, "node_modules", "demo");
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ dependencies: { demo: "*" }, optionalDependencies: { absent: "*" } }));
  const manifest = (license) => writeFileSync(join(lib, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0", license }));
  assert.throws(() => inventory(app, []), /Missing dependency demo/);
  manifest();
  assert.throws(() => inventory(app, []), /missing declaration/);
  manifest("UNLICENSED");
  assert.throws(() => inventory(app, []), /Review the license/);
  manifest("MIT");
  assert.throws(() => inventory(app, []), /Missing license text/);
  writeFileSync(join(lib, "LICENSE"), "Fixture attribution");
  assert.match(render(inventory(app, [])), /Fixture attribution/);
});
