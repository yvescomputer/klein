// Writes ../src/data/tex.json: what KaTeX knows about letters, commands and shapes, out of its own sources.
//   node window/crates/prose/tools/tex.mjs        (in apps/klein)
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
const src = new URL("../../../../node_modules/katex/src/", import.meta.url);
const entry = `
import symbols from "./symbols"; import macros from "./macros"; import functions from "./functions"; import environments from "./environments";
import metrics from "./fontMetricsData"; import { path, sqrtPath, tallDelim, phasePath } from "./svgGeometry"; import accents from "./unicodeAccents"; import unicode from "./unicodeSymbols";
import { uSubsAndSups, unicodeSubRegEx } from "./unicodeSupOrSub"; import { extraCharacterMap } from "./fontMetrics"; import { supportedCodepoint } from "./unicodeScripts"; import { images } from "./stretchy"; import colors from "color-name";
export { symbols, macros, functions, environments, metrics, path, sqrtPath, tallDelim, phasePath, accents, unicode, uSubsAndSups, unicodeSubRegEx, extraCharacterMap, supportedCodepoint, images, colors };`;
// Two tables are private to their files.
const open = { name: "open", setup(b) {
  b.onLoad({ filter: /katex.*(stretchy|fontMetrics)\.ts$/ }, ({ path }) => ({ loader: "ts", contents: readFileSync(path, "utf8").replace(/^const extraCharacterMap/m, "export const extraCharacterMap").replace(/$/, "") + (path.endsWith("stretchy.ts") ? "\nexport const images = katexImagesData;" : "") }));
  b.onResolve({ filter: /^color-name$/ }, () => ({ path: new URL("../../../../../../node_modules/.pnpm/color-name@1.1.4/node_modules/color-name/index.js", import.meta.url).pathname }));
} };
const made = await build({ stdin: { contents: entry, resolveDir: src.pathname, loader: "ts" }, bundle: true, write: false, format: "esm", plugins: [open], logLevel: "error" });
const k = await import("data:text/javascript;base64," + Buffer.from(made.outputFiles[0].contents).toString("base64"));

const symbols = {};
for (const mode of ["math", "text"]) {
  symbols[mode] = {};
  for (const [name, s] of Object.entries(k.symbols[mode])) symbols[mode][name] = [s.font === "ams", s.group, ...(s.replace ? [s.replace] : [])];
}
const macros = {}, written = [];
for (const [name, m] of Object.entries(k.macros)) {
  if (typeof m === "string") macros[name] = m;
  else if (typeof m === "function") written.push(name);
  else throw new Error("unknown macro " + name);
}
const functions = {};
for (const [name, f] of Object.entries(k.functions)) functions[name] = {
  kind: f.type, args: f.numArgs, optional: f.numOptionalArgs ?? 0, types: f.argTypes ?? [],
  ...(f.allowedInArgument ? { inArgument: true } : {}), ...(f.allowedInText ? { inText: true } : {}), ...(f.allowedInMath === false ? { notInMath: true } : {}), ...(f.infix ? { infix: true } : {}), ...(f.primitive ? { primitive: true } : {}),
};
const environments = {};
for (const [name, e] of Object.entries(k.environments)) environments[name] = e.numArgs ?? 0;
// A shape that grows: what depends on its height is written as "@" and what is added to the height.
const grown = (draw) => {
  const at = (m) => draw(m).match(/-?[\d.]+|[^-\d.]+|-/g), [a, b] = [at(1e6), at(2e6)];
  return a.map((part, i) => part === b[i] ? part : `{${part.startsWith("-") ? "-" : "+"}${Math.abs(+part) - 1e6}}`).join("").replaceAll("MM", "M");
};
const paths = { ...k.path };
for (const name of ["sqrtMain", "sqrtSize1", "sqrtSize2", "sqrtSize3", "sqrtSize4"]) paths[name] = k.sqrtPath(name, 0, 0);
paths.sqrtTall = grown((m) => k.sqrtPath("sqrtTall", 0, m));
for (const name of ["lbrack", "rbrack", "vert", "doublevert", "lfloor", "rfloor", "lceil", "rceil", "lparen", "rparen"]) paths["tall-" + name] = grown((m) => k.tallDelim(name, m));
const letters = Object.fromEntries(Object.entries(k.uSubsAndSups).map(([c, to]) => [c, [k.unicodeSubRegEx.test(c), to]]));
const scripts = []; // Ranges of letters that take the room of an M
for (let c = 0; c < 0x10000; c++) if (k.supportedCodepoint(c)) { const last = scripts.at(-1); if (last?.[1] === c - 1) last[1] = c; else scripts.push([c, c]); }
const colors = Object.fromEntries(Object.entries(k.colors).map(([n, [r, g, b]]) => [n, r * 65536 + g * 256 + b]));
// Browsers go by how wide the fonts say a sign is, which for some is not what KaTeX's own list says. Accents have no
// width there, but one in the layout.
const advances = (font) => {
  const file = readFileSync(new URL(`../../../../node_modules/katex/dist/fonts/KaTeX_${font}.ttf`, import.meta.url));
  const table = Object.fromEntries(Array.from({ length: file.readUInt16BE(4) }, (_, n) => [file.toString("latin1", 12 + 16 * n, 16 + 16 * n), file.readUInt32BE(20 + 16 * n)]));
  const em = file.readUInt16BE(table.head + 18), long = file.readUInt16BE(table.hhea + 34), widths = new Map();
  for (let n = 0; n < file.readUInt16BE(table.cmap + 2); n++) {
    const at = table.cmap + file.readUInt32BE(table.cmap + 8 + 8 * n);
    if (file.readUInt16BE(at) !== 4) continue;
    const segments = file.readUInt16BE(at + 6) / 2;
    for (let s = 0; s < segments; s++) {
      const word = (row) => at + 14 + 2 * s + 2 * segments * row + (row ? 2 : 0);
      const end = file.readUInt16BE(word(0)), start = file.readUInt16BE(word(1)), delta = file.readUInt16BE(word(2)), from = file.readUInt16BE(word(3));
      for (let code = start; code <= end && code < 0xffff; code++) {
        let glyph = from ? file.readUInt16BE(word(3) + from + 2 * (code - start)) : code;
        if (glyph || !from) glyph = (glyph + delta) & 0xffff;
        if (glyph) widths.set(code, file.readUInt16BE(table.hmtx + 4 * Math.min(glyph, long - 1)) / em);
      }
    }
  }
  return widths;
};
const metrics = Object.fromEntries(Object.entries(k.metrics).map(([font, all]) => {
  const widths = advances(font);
  return [font, Object.fromEntries(Object.entries(all).map(([code, [d, h, italic, skew, w]]) => {
    const own = widths.get(Number(code));
    return [code, [d, h, italic, skew, own && Math.abs(own - w) > 0.002 ? own : w]];
  }))];
}));
writeFileSync(new URL("../src/data/tex.json", import.meta.url), JSON.stringify({ metrics, symbols, macros, functions, environments, paths, images: Object.fromEntries(Object.entries(k.images).map(([n, [parts, w, h, side]]) => [n, [parts, w, h, side ?? null]])), accents: k.accents, unicode: k.unicode, scripts, letters, alike: k.extraCharacterMap, colors }) + "\n");
console.log("macros in Rust:", written.join(" "));
const kinds = {}; for (const [n, f] of Object.entries(functions)) (kinds[f.kind] ??= []).push(n);
console.log(Object.entries(kinds).map(([a, b]) => a + ": " + b.join(" ")).join("\n"));
