// Keeps of a layout.json what the tests compare: where each line of text and each box is.  node trim.mjs <layout.json>
import { readFileSync, writeFileSync } from "node:fs";
const all = JSON.parse(readFileSync(process.argv[2], "utf8")), out = {};
const BOXES = /^(code|kbd|mark|img|input|hr|summary|table|tr|blockquote)$/;
for (const [name, root] of Object.entries(all)) {
  const lines = [], boxes = [], math = [];
  const walk = (n, size) => {
    for (const k of n.kids ?? []) {
      if (k.lines) { for (const [x, y, w, , text] of k.lines) if (text.trim()) lines.push([text.trim(), x, y, w, size]); continue; }
      const cls = k.class ?? "", [x, y, w, h] = k.box;
      if (/\bbtn\b|\bkatex-display\b/.test(cls) && !cls.includes("katex")) continue;
      if (cls === "katex" || cls.startsWith("katex ")) { formula(k, math); continue; }
      if (BOXES.test(k.tag) && !cls.includes("hljs")) boxes.push([k.tag, x, y, w, h]);
      if (/\b(code-block|diff-line|diff-gap|diff-note|changes-row)\b/.test(cls)) boxes.push([cls, x, y, w, h]);
      walk(k, parseFloat(k.font));
    }
  };
  // A formula: its glyphs, and its box. Only that of the base is the height of what is drawn.
  const formula = (n, to) => {
    const glyphs = [], bases = [];
    const inner = (e) => {
      if ((e.class ?? "").includes("katex-base") || e.class === "base") bases.push(e.box);
      for (const k of e.kids ?? []) { if (k.lines) { for (const [x, y, w, h, text] of k.lines) glyphs.push([text.replaceAll("\u200b", ""), x, y, w, h, parseFloat(e.font)]); } else inner(k); }
    };
    inner(n);
    to.push({ box: n.box, bases, glyphs: glyphs.filter((g) => g[0]) });
  };
  walk(root, parseFloat(root.font));
  out[name] = { call: root.call, args: root.args, height: root.box[3], lines, boxes, ...(math.length ? { math } : {}) };
}
writeFileSync(new URL("../tests/expected/layout.json", import.meta.url), "{\n" + Object.entries(out).map(([k, v]) => JSON.stringify(k) + ":" + JSON.stringify(v)).join(",\n") + "\n}\n");
