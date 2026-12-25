import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../src/renderer/ui/css/", import.meta.url);
/** Every rule of the look: its file, its selectors one by one, and its body. */
const rules = readdirSync(dir).flatMap((file) => {
  const css = readFileSync(new URL(file, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((rule) => ({
    file,
    // Commas inside :is() and :not() don't part selectors.
    selectors: rule[1]!.split(/,(?![^()]*\))/).map((selector) => selector.trim()),
    body: rule[2]!,
  }));
});

describe("glass", () => {
  // A frosted element is the backdrop of all it contains. A menu opened inside one can blur only that
  // element, and shows the page through it sharp.
  it("is never on an element that menus open in, only on a layer behind them", () => {
    const holdsMenus = /\.(app|panes|chat|composer-shell|composer-content|composer-dock-row|composer-tray|pearl|side-panel)(?![\w-])(\[[^\]]*\]|:[\w-]+(\((?:[^()]|\([^()]*\))*\))?)*$/;
    const frosted = rules
      .filter(({ body }) => /backdrop-filter:(?!\s*none)/.test(body))
      .flatMap(({ file, selectors }) => selectors.filter((selector) => holdsMenus.test(selector)).map((selector) => `${file}: ${selector}`));
    expect(frosted).toEqual([]);
  });

  // The base sheets frost these two, so the look has to say no.
  it("is taken off the composer's box and tray", () => {
    for (const name of [".pearl", ".composer-tray"]) {
      expect(rules.some(({ selectors, body }) => selectors.includes(name) && /backdrop-filter:\s*none/.test(body)), name).toBe(true);
    }
  });
});

describe("corners", () => {
  it("come from the scale in tokens.css, so that nested ones can follow each other", () => {
    const loose = rules.flatMap(({ file, selectors, body }) =>
      [...body.matchAll(/(?:^|[\s;])border(?:-\w+-\w+)?-radius:\s*([^;]+)/g)]
        .flatMap((match) => match[1]!.match(/(?<![\w.-])\d+px/g) ?? [])
        // Hairlines, dots and pills aren't on the scale; 3px is a gap inside calc().
        .filter((value) => parseInt(value) > 3 && value !== "999px")
        .map((value) => `${file}: ${selectors[0]} ${value}`));
    expect(loose).toEqual([]);
  });
});
