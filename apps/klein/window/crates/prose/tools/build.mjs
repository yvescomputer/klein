// The page for electron.cjs, and what it is asked to show.
import { build } from "esbuild";
import { cp, writeFile, mkdir } from "node:fs/promises";
import { samples, wraps, formulas } from "./samples.mjs";
import { patches } from "./patches.mjs";
const out = process.argv[2];
await build({ entryPoints: { page: "window/crates/prose/tools/page.tsx" }, outdir: out, bundle: true, format: "esm", target: "chrome130", logLevel: "error", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
await build({ entryPoints: { klein: "src/renderer/ui/style.css" }, outdir: out, bundle: true, external: ["*.woff2"], target: "chrome130", logLevel: "error" });
await mkdir(out + "/fonts"); await mkdir(out + "/katex");
for (const face of ["geist", "geist-mono"]) for (const range of ["latin", "latin-ext"]) for (const italic of ["", "-italic"])
  await cp(`font/files/${face.replace("geist", "outremer")}-${range}${italic}.woff2`, `${out}/fonts/${face}-${range}${italic}.woff2`);
await cp("node_modules/katex/dist/katex.min.css", out + "/katex/katex.min.css");
await cp("node_modules/katex/dist/fonts", out + "/katex/fonts", { recursive: true });
await writeFile(out + "/index.html", '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="katex/katex.min.css"><link rel="stylesheet" href="klein.css"></head><body><div id="root"></div><script type="module" src="page.js"></script></body></html>');
const jobs = [
  ...samples.map((s) => ({ name: s.name, call: "showMarkdown", args: [s.md, 736], picture: true })),
  ...samples.map((s) => ({ name: s.name + "-narrow", call: "showMarkdown", args: [s.md, 420] })),
  ...["words", "lists", "quotes", "headings"].map((n) => ({ name: n + "-live", call: "showMarkdown", args: [samples.find((s) => s.name === n).md, 736, "msg-assistant streaming", true], picture: n !== "headings" })),
  ...wraps.map((w, i) => ({ name: "wrap-" + i, call: "showMarkdown", args: [w.text, w.width] })),
  ...formulas.map((f, i) => ({ name: "formula-" + i, call: "showMarkdown", args: ["$$" + f + "$$", 736], picture: i < 100 })),
  ...formulas.map((f, i) => ({ name: "inline-" + i, call: "showMarkdown", args: ["a \\(" + f + "\\) b", 736] })),
  ...patches.flatMap((p) => [{ name: "diff-" + p.name, call: "showDiff", args: [p.patch, 720, true], picture: true }, { name: "diff-" + p.name + "-plain", call: "showDiff", args: [p.patch, 720, false], picture: true }]),
  { name: "file-diff", call: "showFile", args: [{ path: "src/lib/backoff.ts", status: "added", additions: 3, deletions: 1, patch: patches[0].patch }, 720], picture: true },
];
await writeFile(out + "/jobs.json", JSON.stringify(jobs));
