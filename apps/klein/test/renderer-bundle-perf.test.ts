import { performance } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build, type Plugin } from "esbuild";
import { describe, expect, it } from "vitest";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The same substitution build.mjs applies to the packaged renderer. */
const lazyRendererEngines: Plugin = {
  name: "lazy-renderer-engines",
  setup(builder) {
    builder.onResolve({ filter: /^\.\/(?:math|vim)-engine\.js$/ }, (args) => ({
      path: join(args.resolveDir, args.path.replace(/\.js$/, ".lazy.ts")),
    }));
  },
};

const define = { "process.env.NODE_ENV": '"production"' };

/** Median V8 parse+compile of a classic script (module imports stripped: dynamic import() stays valid). */
function parseMs(code: string): number {
  const script = code.replace(/^(?:import\{[^}]*\}from"[^"]*";)+/, "");
  new vm.Script(script, { filename: "warmup.js" });
  const times: number[] = [];
  for (let i = 0; i < 7; i += 1) {
    const t0 = performance.now();
    new vm.Script(script, { filename: `bundle-${i}.js` });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)]!;
}

describe("renderer bundle split & startup cost", () => {
  it("ships a minified ESM entry without KaTeX or CodeMirror, which load as their own chunks", async () => {
    const before = await build({
      entryPoints: [join(app, "src/renderer/renderer.tsx")],
      bundle: true,
      format: "iife",
      define,
      write: false,
      outfile: "renderer.js",
      logLevel: "silent",
    });
    const after = await build({
      entryPoints: { renderer: join(app, "src/renderer/renderer.tsx") },
      outdir: "out",
      entryNames: "[name]",
      chunkNames: "chunks/[name]-[hash]",
      bundle: true,
      format: "esm",
      splitting: true,
      minify: true,
      legalComments: "none",
      target: "chrome130",
      plugins: [lazyRendererEngines],
      define,
      write: false,
      logLevel: "silent",
    });

    const beforeJs = before.outputFiles[0]!.text;
    const entry = after.outputFiles.find((file) => file.path.endsWith(`${join("out", "renderer.js")}`))!;
    const chunks = after.outputFiles.filter((file) => file.path.includes(join("out", "chunks")));
    const math = chunks.find((file) => /math-engine-impl-[\w]+\.js$/.test(file.path));
    const vimChunk = chunks.find((file) => /vim-engine-impl-[\w]+\.js$/.test(file.path));
    expect(math).toBeDefined();
    expect(vimChunk).toBeDefined();

    // Statically imported shared chunks count towards startup too, however deep.
    const startup = [entry];
    for (const file of startup) {
      for (const [, name] of file.text.matchAll(/(?:^|;)import(?:\{[^}]*\}from)?"\.\/(?:chunks\/)?([^"/]+\.js)";/g)) {
        const chunk = chunks.find((candidate) => candidate.path.endsWith(name!));
        if (chunk !== undefined && !startup.includes(chunk)) startup.push(chunk);
      }
    }
    const startupText = startup.map((file) => file.text).join("\n");
    const startupBytes = startup.reduce((sum, file) => sum + file.contents.byteLength, 0);

    // KaTeX and CodeMirror only come through their dynamic import()s, and so does each interface.
    expect(startupText).not.toContain("katex-display");
    expect(startupText).not.toContain("cm-editor");
    expect(startupText).toMatch(/import\("\.\/(?:chunks\/)?math-engine-impl-[\w]+\.js"\)/);
    expect(startupText).toMatch(/import\("\.\/(?:chunks\/)?vim-engine-impl-[\w]+\.js"\)/);

    const beforeBytes = Buffer.byteLength(beforeJs);
    const beforeParse = parseMs(beforeJs);
    const afterParse = startup.reduce((sum, file) => sum + parseMs(file.text.replace(/export\{[^}]*\};?\s*$/, "")), 0);
    expect(startupBytes * 2.5).toBeLessThan(beforeBytes);
    console.info(
      `[bench] renderer startup JS: ${(beforeBytes / 1024).toFixed(0)} KB -> ${(startupBytes / 1024).toFixed(0)} KB ` +
        `(${(beforeBytes / startupBytes).toFixed(1)}x smaller); V8 parse+compile ${beforeParse.toFixed(1)}ms -> ${afterParse.toFixed(1)}ms; ` +
        `lazy chunks: KaTeX ${(math!.contents.byteLength / 1024).toFixed(0)} KB, CodeMirror+Vim ${(vimChunk!.contents.byteLength / 1024).toFixed(0)} KB`,
    );
  }, 60_000);
});

