// Writes src/generated/*.rs and tests/themes.json from the TypeScript the React window uses.
//   node crates/look/tools/generate.mjs        (from apps/klein/window, with apps/klein's packages installed)
// Everything here is drawn or listed by hand over there; copying it by hand would only add mistakes.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const look = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const klein = resolve(look, "../../..");
const { build } = createRequire(join(klein, "package.json"))("esbuild");

// Not exported over there, because nothing else needed them.
const ALSO = {
  "brand-icons.tsx": ["BRAND_PATHS", "IN_COLOR", "MODEL_BRANDS"],
  "editor-icons.tsx": ["LOGOS"],
  "menu-icons.ts": ["ACTIONS", "GROUPS"],
  "klein-mark.tsx": ["MONO_PATH"],
};
const out = mkdtempSync(join(tmpdir(), "klein-look-"));
await build({
  stdin: {
    contents: `
      export { renderToStaticMarkup as markup } from "react-dom/server";
      export { createElement } from "react";
      export * as icons from "./src/renderer/icons/index.ts";
      export * as menu from "./src/renderer/menu-icons.ts";
      export * as brand from "./src/renderer/brand-icons.tsx";
      export * as editor from "./src/renderer/editor-icons.tsx";
      export * as mark from "./src/renderer/klein-mark.tsx";
      export * as themes from "./src/shared/themes.ts";`,
    resolveDir: klein,
  },
  bundle: true, format: "cjs", platform: "node", jsx: "automatic", outfile: join(out, "all.cjs"), logLevel: "warning", define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "also",
    setup: (b) => b.onLoad({ filter: /(brand-icons|editor-icons|klein-mark)\.tsx$|menu-icons\.ts$/ }, ({ path }) => ({
      contents: `${readFileSync(path, "utf8")}\nexport { ${ALSO[basename(path)].join(", ")} };`, loader: path.endsWith("x") ? "tsx" : "ts",
    })),
  }],
});
const { default: ts } = await import(pathToFileURL(join(out, "all.cjs")));
rmSync(out, { recursive: true });

const str = (s) => {
  if (!s.includes('"') && !s.includes("\\")) return `"${s}"`;
  // A colour in an svg (`"#fff"`) would end a string with one hash.
  const marks = s.includes('"#') ? "##" : "#";
  return `r${marks}"${s}"${marks}`;
};
const screaming = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
const head = (from) => `// Made by tools/generate.mjs from ${from}. Do not edit.\n\n`;
mkdirSync(join(look, "src/generated"), { recursive: true });
const write = (name, text) => writeFileSync(join(look, "src/generated", name), text);

// ---- Klein's own icons ----

const icons = Object.entries(ts.icons).filter(([, v]) => v?.drawing !== undefined);
const constant = new Map(); // what a component is called in Rust; the first name of those with two (LoaderCircle is Loader2)
let rust = head("src/renderer/icons/index.ts") + "use crate::icons::Icon;\n\n";
for (const [name, icon] of icons) {
  const c = screaming(name);
  if (constant.has(icon)) {
    rust += `pub const ${c}: Icon = ${constant.get(icon)};\n`;
    continue;
  }
  constant.set(icon, c);
  const d = icon.drawing;
  const known = ["tint", "quiet", "fine", "rich", "line", "dot", "turn", "flip"];
  for (const key of Object.keys(d)) if (!known.includes(key)) throw new Error(`${name} has a layer "${key}" nobody draws`);
  const layers = known.slice(0, 6).filter((k) => d[k] !== undefined).map((k) => `${k}: ${str(d[k])}, `).join("");
  const place = `${d.turn !== undefined ? `turn: ${d.turn.toFixed(1)}, ` : ""}${d.flip ? "flip: true, " : ""}`;
  rust += `pub const ${c}: Icon = Icon { name: ${str(icon.displayName)}, ${layers}${place}..Icon::NONE };\n`;
}
rust += `\n/// Every icon with its name in the TypeScript.\npub const ALL: &[(&str, Icon)] = &[\n${icons.map(([n, i]) => `    (${str(n)}, ${constant.get(i)}),\n`).join("")}];\n`;
write("icons.rs", rust);

// ---- Which icon an action has ----

// Every pattern is words at the start of the label, or one whole label.
const words = (re) => {
  const m = /^\^(?:\(([a-z |]+)\))?([a-z ]*)(\$?)$/.exec(re.source);
  if (!m || re.flags !== "i") throw new Error(`cannot put ${re} in Rust`);
  return { words: (m[1] ?? "").split("|").map((w) => w + m[2]), whole: m[3] === "$" };
};
rust = head("src/renderer/menu-icons.ts") + "use super::icons::*;\nuse crate::icons::Icon;\n\n";
rust += "/// Words a label starts with (or, if `true`, is), and its icon. The first that fits counts.\npub(crate) const ACTIONS: &[(&[&str], bool, Icon)] = &[\n";
for (const [re, icon] of ts.menu.ACTIONS) {
  const w = words(re);
  rust += `    (&[${w.words.map(str).join(", ")}], ${w.whole}, ${constant.get(icon)}),\n`;
}
rust += "];\n\npub(crate) const GROUPS: &[(&str, Icon)] = &[\n";
for (const [name, icon] of Object.entries(ts.menu.GROUPS)) rust += `    (${str(name)}, ${constant.get(icon)}),\n`;
write("actions.rs", `${rust}];\n`);

// ---- Brands, editors and Klein's mark ----

const svg = (element) => ts.markup(element)
  .replace(/ (aria-hidden|focusable|class|style)="[^"]*"/g, "")
  .replace(/:(R\w+):/g, "$1") // React's ids hold colons, which a reference inside url() may not
  .replace(/^<svg(?![^>]*xmlns)/, '<svg xmlns="http://www.w3.org/2000/svg"');
// One colour, that of the text, can be drawn as an icon; anything else is a picture.
const logo = (s) => `Logo { svg: ${str(s)}, tinted: ${s.includes("currentColor") || !/fill="(url|#)/.test(s)} }`;
rust = head("src/renderer/brand-icons.tsx, editor-icons.tsx and klein-mark.tsx") + "use crate::marks::Logo;\n\n";
const brand = (color) => Object.keys(ts.brand.BRAND_PATHS).filter((b) => !color || ts.brand.IN_COLOR[b])
  .map((b) => `    (${str(b)}, ${logo(svg(ts.createElement(ts.brand.BrandIcon, { brand: b, color, size: 24 })).replace(color ? / fill="currentColor"/ : /$^/, ""))}),\n`).join("");
rust += `/// In the colour of the text.\npub(crate) const BRANDS: &[(&str, Logo)] = &[\n${brand(false)}];\n\n/// In their own colours, where they have some.\npub(crate) const BRANDS_IN_COLOR: &[(&str, Logo)] = &[\n${brand(true)}];\n\n`;
const editors = ["Cursor", ...Object.keys(ts.editor.LOGOS)];
rust += `pub(crate) const EDITORS: &[(&str, Logo)] = &[\n${editors.map((e) => `    (${str(e)}, ${logo(svg(ts.createElement(ts.editor.editorIcon(e), { size: 24 })))}),\n`).join("")}];\n\n`;
rust += `pub(crate) const PROVIDERS: &[(&str, &str)] = &[${Object.entries(ts.brand.PROVIDER_BRANDS).map(([p, b]) => `(${str(p)}, ${str(b)})`).join(", ")}];\n\n`;
const mark = (name, element) => `pub(crate) const ${name}: &str = ${str(svg(element))};\n`;
// The eyes blink, so they are elements of their own.
rust += `pub(crate) const MARK_TILE: &str = ${str(svg(ts.createElement(ts.mark.KleinMark, { size: 36 })).replace(/<g[^>]*>.*<\/g>/, ""))};\n`;
rust += mark("MARK_MONO", ts.createElement(ts.mark.MonoKleinMark, { size: 24 })) + mark("MARK_SAD", ts.createElement(ts.mark.SadKleinMark, { size: 24 }));
write("marks.rs", rust);

// ---- Colour themes ----

const COLORS = ["background", "foreground", "accent", "sidebar", "muted", "popover", "red", "orange", "yellow", "green", "cyan", "blue", "magenta"];
const palette = (p) => p === undefined ? "None" : `Some(Shipped { ${COLORS.map((c) => `${c}: ${c === "background" || c === "foreground" ? str(p[c]) : p[c] === undefined ? "None" : `Some(${str(p[c])})`}`).join(", ")} })`;
rust = head("src/shared/themes.ts") + "use crate::themes::Shipped;\n\n/// Id, name, light and dark.\npub(crate) const THEMES: &[(&str, &str, Option<Shipped>, Option<Shipped>)] = &[\n";
for (const t of ts.themes.BUILTIN_THEMES) rust += `    (${str(t.id)}, ${str(t.name)}, ${palette(t.light)}, ${palette(t.dark)}),\n`;
write("themes.rs", `${rust}];\n`);

// What the TypeScript makes of them, and of palettes that leave things out: the Rust has to come to the same.
const bare = [
  ["light", { background: "#fbfaf7", foreground: "#1d1c1a", accent: "#c2410c" }],
  ["dark", { background: "#1a1917", foreground: "#e8e6e1" }],
  ["dark", { background: "#101010", foreground: "#444444", accent: "#ffff00", yellow: "#ffe000" }],
  ["light", { background: "#ffffff", foreground: "#bbbbbb", blue: "#77aaff", popover: "#eeeeee", sidebar: "#dddddd" }],
];
const cases = [
  ...ts.themes.BUILTIN_THEMES.flatMap((t) => ["light", "dark"].filter((m) => t[m]).map((m) => [m, t[m]])),
  ...bare,
].map(([mode, p]) => ({ mode, palette: p, tokens: ts.themes.themeTokens(p, mode) }));
writeFileSync(join(look, "tests/themes.json"), `${JSON.stringify(cases, null, 1)}\n`);
console.log(`${icons.length} icons, ${ts.menu.ACTIONS.length} actions, ${editors.length} editors, ${cases.length} palettes`);
