import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../src/renderer/", import.meta.url);
const sheets = (dir: string) => readdirSync(new URL(dir, root)).filter((file) => file.endsWith(".css")).map((file) => dir + file);

/** The compounds of a selector that carry `:has()` themselves, without what is in its parentheses. */
function anchors(selector: string): string[] {
  let depth = 0;
  let flat = "";
  for (const char of selector) {
    if (char === ")") depth -= 1;
    if (depth === 0 || (depth === 1 && char === "(")) flat += char;
    if (char === "(") depth += 1;
  }
  // `:not(:has(x))` and `:is(:has(x))` make their element an anchor too.
  const nested = selector.replace(/:(?:not|is|where)\(\s*:has\(/g, ":has(");
  return [...new Set([...flat.split(/[\s>+~]+/).filter((part) => part.includes(":has(")), ...(nested.match(/[.\w\-[\]="]+:has\(/g) ?? [])])];
}

describe("streaming a reply", () => {
  // Each word a reply gains adds nodes. Blink then restyles below every element around them that some
  // `:has()` hangs on: with one on `.app`, each row and button in the window, for every word.
  it("sits in nothing that :has() hangs on", () => {
    const around = /(^|[\s>+~(,])(html|body|:root|#root|main|#workspace|\.(app|live-ui-stage|panes|chat|thread|thread-inner|message-group|msg-assistant|markdown))(?![\w-])[^\s>+~]*:has\(/;
    const found = [...sheets(""), ...sheets("ui/css/")].flatMap((file) => {
      const css = readFileSync(new URL(file, root), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      return [...css.matchAll(/([^{};]+)\{/g)].flatMap((rule) => anchors(rule[1]!)).filter((part) => around.test(part)).map((part) => `${file}: ${part}`);
    });
    expect(found).toEqual([]);
  });

  it("would be told of one", () => {
    expect(anchors(".app:not(:has(.side-panel)) .toolbar")).toContain(".app:has(");
    expect(anchors(".chat:has(.composer-shell [x]) .jump")).toContain(".chat:has(");
    expect(anchors(".jump-anchor:has(~ .chat .x) .y").some((part) => part.startsWith(".chat"))).toBe(false);
  });
});
