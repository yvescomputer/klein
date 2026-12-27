import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const pi = join(app, "node_modules", "@klein-kit", "core", "dist", "providers", "pi");

/** What a module loads at runtime: type-only imports are erased. */
function runtimeImports(source: string): string[] {
  return [...source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s+"([^"]+)"/gm)].map((match) => match[1]!);
}

describe("packaged build", () => {
  // Pi loads the gate itself, outside Electron, so it can't read it inside app.asar.
  it("unpacks Pi's permission gate and everything it loads", () => {
    const config = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as {
      build: { asarUnpack: string[] };
    };
    expect(config.build.asarUnpack).toContain("node_modules/@klein-kit/core/dist/providers/pi/*.js");
    expect(config.build.asarUnpack).toContain("node_modules/@klein-kit/core/package.json");

    const checked = readFileSync(join(app, "build", "after-pack.mjs"), "utf8");
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      expect(checked).toContain(`dist/providers/pi/${file}.js`);
      for (const specifier of runtimeImports(readFileSync(join(pi, `${file}.js`), "utf8"))) {
        if (specifier.startsWith("node:")) continue;
        // The unpack glob covers this directory only, not its neighbours.
        expect(specifier, `${file}.js imports ${specifier}`).toMatch(/^\.\/[^/]+\.js$/);
        visit(specifier.slice(2, -3));
      }
    };
    visit("permission-gate");
  });

  // /usr/bin/klein is the command line, run by the app's Electron as Node;
  // a symlink to the app itself would open a window for `klein serve`.
  it("installs the command line as /usr/bin/klein", () => {
    const config = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as {
      build: { files: string[]; pacman: { fpm: string[] } };
    };
    expect(config.build.pacman.fpm).toContain("build/linux/klein=/usr/bin/klein");
    const wrapper = join(app, "build", "linux", "klein");
    expect(lstatSync(wrapper).isSymbolicLink()).toBe(false);
    if (process.platform !== "win32") expect(lstatSync(wrapper).mode & 0o111).toBe(0o111);
    const script = readFileSync(wrapper, "utf8");
    // LF even in a Windows checkout (.gitattributes): sh reads a CR as part of the line.
    expect(script.startsWith("#!/bin/sh\n")).toBe(true);
    expect(script).toContain('ELECTRON_RUN_AS_NODE=1 exec /opt/Klein/klein /opt/Klein/resources/app.asar/dist/cli.js "$@"');
    expect(readFileSync(join(app, "build.mjs"), "utf8")).toContain('outfile: "dist/cli.js"');
    expect(config.build.files).toContain("dist/**");
  });
});
