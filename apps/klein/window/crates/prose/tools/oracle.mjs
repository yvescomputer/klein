// What Klein's own sources make of the texts in samples.mjs, code.mjs and cases.mjs, for the Rust tests to compare with.
//   node window/crates/prose/tools/oracle.mjs        (in apps/klein)
import { build } from "esbuild";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { code } from "./code.mjs";
import { samples } from "./samples.mjs";
import { codeCases, markdown, streams } from "./cases.mjs";

const out = new URL("./.oracle.mjs", import.meta.url);
await build({
  stdin: { contents: `export * from "./src/renderer/markdown.ts"; export { default as hljs } from "highlight.js/lib/common";`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, format: "esm", platform: "node", outfile: out.pathname, logLevel: "warning", jsx: "automatic",
  // Only the source of a formula counts here: its marks are KaTeX's, and drawn another way in the window.
  plugins: [{ name: "no-math", setup(b) { b.onResolve({ filter: /math-engine/ }, () => ({ path: "math", namespace: "math" })); b.onLoad({ filter: /./, namespace: "math" }, () => ({ contents: 'export const renderTexNow = () => "";' })); } }],
  banner: { js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);` },
});
const klein = await import(out.href).finally(() => rmSync(out));
const save = (name, value) => writeFileSync(new URL(`../tests/expected/${name}.json`, import.meta.url), JSON.stringify(value, null, 0).replaceAll("},{", "},\n{") + "\n");
const strip = (blocks) => blocks.map((html) => html.replace(/<button [^>]*class="btn[\s\S]*?<\/button>/g, ""));

const named = Object.entries(code).map(([language, text]) => ({ language, text, html: klein.hljs.highlight(text, { language }).value, relevance: klein.hljs.highlight(text, { language }).relevance }));
const guessed = [...Object.values(code), ...codeCases].map((text) => { const r = klein.hljs.highlightAuto(text); return { text, language: r.language ?? null, html: r.value, relevance: r.relevance }; });
save("highlight", named);
save("guess", guessed);
if (process.argv[2]) {
  // More texts of any size from a file, answered next to it: [[language | null, text]], where "=" is Markdown.
  const more = JSON.parse(readFileSync(process.argv[2], "utf8"));
  writeFileSync(process.argv[2] + ".out", JSON.stringify(more.map(([language, text]) => {
    if (language === "=") return { language, text, html: strip(klein.markdownBlocks(text, false)).join("\u0001") };
    const r = language ? klein.hljs.highlight(text, { language }) : klein.hljs.highlightAuto(text);
    return { language: r.language ?? null, text, html: r.value, relevance: r.relevance };
  })));
}
save("markdown", [...samples.map(({ md }) => md), ...markdown].map((text) => ({ text, blocks: strip(klein.markdownBlocks(text, false)), live: strip(klein.markdownBlocks(text, true)) })));
save("streams", streams.map((text) => {
  const cache = { html: new Map() }, steps = [];
  let before = [];
  // Each step as how many blocks stay and the ones after them.
  for (let at = 0; at < text.length; at += 7) {
    const blocks = strip(klein.markdownBlocks(text.slice(0, at), true, cache));
    let same = 0;
    while (same < blocks.length && blocks[same] === before[same]) same += 1;
    steps.push([same, blocks.slice(same)]);
    before = blocks;
  }
  return { text, steps, end: strip(klein.markdownBlocks(text, false, cache)) };
}));
