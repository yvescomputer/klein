// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/renderer/items.js";

(globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"] = true;

// Left out: code blocks, "===" headings and "***", where main's block splitting already differs from a fresh render.
const PIECES = [
  "word ", "and ", "a < b ", "x > y ", "Q&A ", "&amp; ", "`code` ", "`a<b>` ", "**bold** ", "*em* ", "~~gone~~ ",
  "[link](https://example.com/a?b=1&c=2) ", "![pic](https://example.com/p.png) ", "https://example.com/x ", "src/app.tsx:12 ",
  "<b>raw</b> ", "<b>open ", "</b> ", "<br> ", "<!-- a > b --> ", "<span title=\"a > b\">s</span> ", "<script>x</script> ", "$x^2$ ",
  "\\* ", "  \n", "\n", "\n\n", "\n\n- item ", "\n\n# Head\n\n", "\n\n> quote ", "\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n",
];

/** A repeatable random number in [0, 1). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function html(host: HTMLElement): string {
  const copy = host.cloneNode(true) as HTMLElement;
  copy.normalize();
  return copy.innerHTML.replace(/>\s+</g, "><").replace(/\s+(<\/div>)$/, "$1");
}

describe("Markdown while it streams", () => {
  it("shows at every step what a fresh render of the same text shows", () => {
    const wrong: string[] = [];
    for (let seed = 1; seed <= 120; seed += 1) {
      const random = seeded(seed);
      let text = "";
      for (let i = 0; i < 14; i += 1) text += PIECES[Math.floor(random() * PIECES.length)]!;
      const host = document.createElement("div");
      const root = createRoot(host);
      for (let at = 0; at < text.length; ) {
        at = Math.min(text.length, at + 1 + Math.floor(random() * 9));
        const shown = text.slice(0, at);
        const fresh = document.createElement("div");
        const freshRoot = createRoot(fresh);
        act(() => {
          root.render(<Markdown streaming text={shown} />);
          freshRoot.render(<Markdown streaming text={shown} />);
        });
        if (html(host) !== html(fresh)) wrong.push(`${seed}: ${JSON.stringify(shown)}\n   got  ${html(host).slice(-170)}\n   want ${html(fresh).slice(-170)}`);
        act(() => freshRoot.unmount());
      }
      act(() => root.unmount());
    }
    expect(wrong).toEqual([]);
  }, 30_000);

  it("doesn't show words in the look of the raw HTML they replace", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(<Markdown streaming text="<!-- a" />));
    expect(host.querySelector("p")?.className).toBe("markdown-raw");
    act(() => root.render(<Markdown streaming text={"<!-- a note -->\nWords"} />));
    expect(host.querySelector("p:last-child")?.textContent).toBe("Words");
    expect(host.querySelector("p:last-child")?.className).toBe("");
    act(() => root.unmount());
  });
});
