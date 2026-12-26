// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../src/renderer/items.js";

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const show = (text: string, streaming = true) => act(() => root.render(<Markdown streaming={streaming} text={text} />));
/** What a reader gets: the boxes a streaming code block keeps its lines in are left out. */
function look(of: HTMLElement): string {
  const copy = of.cloneNode(true) as HTMLElement;
  for (const box of copy.querySelectorAll(".code-lines")) box.replaceWith(...box.childNodes);
  copy.normalize();
  return copy.innerHTML.replace(/>\n+</g, "><").trim();
}
function fresh(text: string, streaming: boolean): string {
  const other = document.createElement("div");
  const otherRoot = createRoot(other);
  act(() => otherRoot.render(<Markdown streaming={streaming} text={text} />));
  const html = look(other);
  act(() => otherRoot.unmount());
  return html;
}
function seeded(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296;
}

const lines = (count: number, line: (i: number) => string) => Array.from({ length: count }, (_, i) => line(i)).join("");
const bullets = (count: number) => lines(count, (i) => `- Item ${i} has \`code-${i}\` and **bold** a < b & c\n`);
const table = (count: number) => "| A | B |\n|---|:-:|\n" + lines(count, (i) => `| row ${i} | \`x${i}()\` **y** |\n`);
const code = (count: number) => lines(count, (i) => i % 9 === 4 ? "\n" : `  const value${i} = "<b>${i}</b>"; // it's ${i}\n`);

const LONG: Record<string, string> = {
  bullets: bullets(30),
  "bullets after words": `Here they are:\n\n${bullets(14)}`,
  "loose bullets": lines(12, (i) => `- One ${i}\n\n  More on ${i}.\n\n`),
  "nested bullets": lines(12, (i) => `- One ${i}\n  - Under *it* ${i}\n    1. Deeper ${i}\n`),
  "bullets turned loose at the end": `${bullets(14)}\n- last\n`,
  "a marker that changes": `${bullets(9)}* other list\n* goes on\n${bullets(5)}`,
  "a lazy line and a heading rule": `${bullets(9)}lazy words\n===\n- more\n`,
  "code in a list": `${bullets(8)}- With code:\n\n  \`\`\`ts\n  const a = 1;\n  const b = 2;\n  \`\`\`\n- After\n`,
  numbers: lines(24, (i) => `${i + 3}. Step ${i} [link](https://example.com/${i})\n`),
  tasks: lines(18, (i) => `- [${i % 2 ? "x" : " "}] Task ${i}\n`),
  "a link explained later": `${lines(10, (i) => `- See [it][ref] ${i}\n`)}\n[ref]: https://example.com/late\n`,
  table: table(24),
  "table with a short row and a long one": `${table(9)}| only one |\n| a | b | c | d |\n${table(4)}`,
  "table that ends in words": `${table(12)}\nAnd that was it.`,
  quote: lines(16, (i) => `> Line ${i} with *stress*\n`),
};

describe("a long block while it streams", () => {
  it.each(Object.entries(LONG))("%s: every step looks as if it was drawn at once", (_name, text) => {
    for (let seed = 1; seed <= 3; seed += 1) {
      const random = seeded(seed * 7919);
      act(() => root.unmount());
      root = createRoot(host);
      for (let at = 0; at < text.length; ) {
        at = Math.min(text.length, at + 1 + Math.floor(random() * 24));
        show(text.slice(0, at));
        expect(look(host)).toBe(fresh(text.slice(0, at), true));
      }
      show(text, false);
      expect(look(host)).toBe(fresh(text, false));
    }
  }, 60_000);

  it("keeps the rows already on screen, and what the reader selected in them", () => {
    for (const [text, more, row] of [[bullets(20), "- One more", "li"], [table(20), "| one | more |", "tbody tr"]] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      show(text);
      const before = [...host.querySelectorAll(row)];
      getSelection()!.selectAllChildren(before[3]!);
      const selected = getSelection()!.toString();
      show(text + more);
      show(`${text}${more} and more`);
      const after = [...host.querySelectorAll(row)];
      expect(after.length).toBe(21);
      expect(before.every((element, i) => after[i] === element)).toBe(true);
      expect(getSelection()!.toString()).toBe(selected);
    }
  });

  it("keeps code exactly as written, line breaks and all", () => {
    for (const body of [code(150), code(60).trimEnd(), `/*\n${lines(120, (i) => ` * note ${i}\n`)} */\n${code(20)}`]) {
      const random = seeded(body.length);
      act(() => root.unmount());
      root = createRoot(host);
      const text = "```ts\n" + body;
      for (let at = 6; at < text.length; ) {
        at = Math.min(text.length, at + 20 + Math.floor(random() * 160));
        show(text.slice(0, at));
        const written = text.slice(6, at);
        expect(host.querySelector("pre")!.textContent!.trimEnd()).toBe(written.trimEnd());
      }
      expect(host.querySelectorAll(".code-lines").length).toBeGreaterThan(1);
      // Joined halfway, a reply starts with everything so far.
      act(() => root.unmount());
      root = createRoot(host);
      show(text);
      expect(host.querySelector("pre")!.textContent!.trimEnd()).toBe(body.trimEnd());
      show(`${text}${text.endsWith("\n") ? "" : "\n"}\`\`\`\n\nDone.`, false);
      expect(host.querySelector("pre")!.textContent!.trimEnd()).toBe(body.trimEnd());
    }
  }, 30_000);

  it("leaves finished lines of code alone", () => {
    const text = "```ts\n" + code(120);
    show(text);
    const before = [...host.querySelectorAll(".code-lines")];
    show(`${text}const more = 1;\nconst`);
    expect(before.every((element, i) => host.querySelectorAll(".code-lines")[i] === element)).toBe(true);
  });

  it("keeps what the reader selected in the code when the reply ends", () => {
    const start = `Look:\n\n\`\`\`ts\n${code(60)}`;
    show(start);
    show(`${start}const last = 1;`);
    const box = host.querySelectorAll(".code-lines")[1]!;
    getSelection()!.selectAllChildren(box);
    const selected = getSelection()!.toString();
    expect(selected).not.toBe("");
    show(`${start}const last = 1;\n\`\`\`\n`, false);
    expect(getSelection()!.toString()).toBe(selected);
    expect(host.querySelector("code")!.textContent).toBe(`${code(60)}const last = 1;`);
  });
});
