import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ButtonVariant } from "../src/renderer/controls.js";

const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
const controls = readFileSync(new URL("../src/renderer/controls.css", import.meta.url), "utf8");
const backdropCss = readFileSync(new URL("../src/renderer/backdrop.css", import.meta.url), "utf8");

/** The custom properties declared directly in a block's body. */
function tokens(block: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) map.set(match[1]!, match[2]!.trim());
  return map;
}

const light = tokens(css.slice(css.indexOf(":root {"), css.indexOf("@media (prefers-color-scheme: dark)")));
const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
const dark = new Map([...light, ...tokens(css.slice(darkStart, css.indexOf("\n}\n", darkStart)))]);

type Rgb = [number, number, number];

function resolve(theme: Map<string, string>, name: string): Rgb {
  const value = theme.get(name);
  if (value === undefined) throw new Error(`${name} is not defined`);
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return resolve(theme, ref[1]!);
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (!hex) throw new Error(`${name} is not a plain colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)) as Rgb;
}

const linear = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("light theme contrast", () => {
  const background = resolve(light, "--background");
  const card = resolve(light, "--card");
  const strip = resolve(light, "--strip");

  it("keeps muted text readable on every surface, the sidebar included", () => {
    const muted = resolve(light, "--muted");
    for (const surface of [background, card, strip]) expect(contrast(muted, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the palette readable as text on the page and on code cards", () => {
    for (const name of ["--p-blue", "--p-violet", "--p-teal", "--p-green", "--p-amber", "--p-rose", "--p-slate", "--p-orange"]) {
      const colour = resolve(light, name);
      expect(contrast(colour, background), name).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour, card), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the strip neutral like every other surface", () => {
    const [r, g, b] = strip;
    expect(r).toBe(g);
    expect(g).toBe(b);
  });
});

describe("danger buttons", () => {
  it("label their fill legibly in both themes", () => {
    for (const theme of [light, dark]) {
      expect(contrast(resolve(theme, "--on-danger"), resolve(theme, "--danger"))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("shared scale", () => {
  const renderer = new URL("../src/renderer/", import.meta.url);
  const sheets = readdirSync(renderer).filter((name) => name.endsWith(".css"))
    .map((name) => [name, readFileSync(new URL(name, renderer), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")] as const);
  const declarations = (sheet: string, property: string) =>
    [...sheet.matchAll(new RegExp(`(?<![\\w-])(?:${property}):\\s*([^;{}]+)[;}]`, "g"))].map((match) => match[1]!);

  it("spaces things in even steps", () => {
    // Above 28px a value is a layout measure (a sheet's margin, room for an icon), not a step.
    // controls.css sizes the controls themselves; COMPONENTS.md documents those.
    const steps = new Set([0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28]);
    for (const [name, sheet] of sheets) {
      if (name === "controls.css") continue;
      for (const value of declarations(sheet, "(?:row-|column-)?gap|(?:padding|margin)(?:-[a-z]+)*")) {
        if (/calc|clamp|min\(|max\(/.test(value)) continue;
        for (const [, px] of value.matchAll(/(?<![\w.])-?(\d+)px/g)) {
          if (Number(px) <= 28) expect(steps, `${name}: ${value}`).toContain(Number(px));
        }
      }
    }
  });

  it("names every layer, curve and shadow", () => {
    for (const [name, sheet] of sheets) {
      for (const value of declarations(sheet, "z-index")) expect(value, name).toMatch(/^(0|auto|var\(--z-[\w-]+\)|calc\(var\(--z-[\w-]+\) - 1\))$/);
      if (name !== "onboarding.css") expect(sheet.replace(/--ease-[\w-]+:[^;]+;/g, ""), name).not.toMatch(/cubic-bezier\((0\.22|0\.32)/);
      if (name === "controls.css") continue;
      // Outer blurred shadows come from the elevation steps; rings and insets are edges, not height.
      for (const value of declarations(sheet, "box-shadow")) expect(value.replace(/inset[^,]*(\([^)]*\))?/g, ""), name).not.toMatch(/\b\d+px -?\d+px (?!9999)\d+px[^,]*rgb\(0 0 0/);
    }
  });

  it("uses only tokens that exist", () => {
    const all = sheets.map(([, sheet]) => sheet).join("\n");
    const defined = new Set([...all.matchAll(/(--(?:z|dur|elevation)-[\w-]+):/g)].map((match) => match[1]));
    for (const [, token] of all.matchAll(/var\((--(?:z|dur|elevation)-[\w-]+)\)/g)) expect(defined, token).toContain(token);
  });

  it("draws icons at three sizes, and illustrations above them", () => {
    for (const name of readdirSync(renderer).filter((entry) => entry.endsWith(".tsx"))) {
      const source = readFileSync(new URL(name, renderer), "utf8");
      for (const [, size] of source.matchAll(/\bsize=\{(\d+)\}/g)) {
        if (Number(size) < 20) expect([12, 14, 16], `${name}: ${size}`).toContain(Number(size));
      }
    }
  });
});

describe("hidden panes", () => {
  it("turns off size containers in them, as reading styles under one crashes the page", () => {
    const rule = /:is\(\.chat, \.start\)\[data-active="false"\],\s*:is\(\.chat, \.start\)\[data-active="false"\] \*\s*\{\s*container-type: normal !important;/;
    expect(css).toMatch(/content-visibility: hidden/);
    expect(css).toMatch(rule);
  });
});

describe("animations", () => {
  it("only name keyframes that exist", () => {
    const sheets = css + backdropCss + controls;
    const defined = new Set([...sheets.matchAll(/@keyframes ([\w-]+)/g)].map((match) => match[1]));
    const used = [...sheets.matchAll(/animation:\s*([\w-]+)/g)].map((match) => match[1]!);
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) if (name !== "none") expect(defined, name).toContain(name);
  });
});

describe("streaming cost", () => {
  // Chromium pools what every :has() rule can touch. One that ends in `> *` or `> :not(.x)`
  // makes each streamed word restyle the whole window (it did, at four times the cost).
  it("ends every :has() selector in something with a name", () => {
    const renderer = new URL("../src/renderer/", import.meta.url);
    const nameless: string[] = [];
    for (const name of readdirSync(renderer, { encoding: "utf8", recursive: true })) {
      if (!name.endsWith(".css")) continue;
      const sheet = readFileSync(new URL(name, renderer), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, prelude] of sheet.matchAll(/([^{};]+)\{/g)) {
        if (prelude!.trim().startsWith("@")) continue;
        for (const selector of outside(prelude!, /,/)) {
          if (!selector.includes(":has(")) continue;
          const last = outside(selector.trim(), /[\s>+~]/).at(-1)!;
          // What :not() rules out names nothing.
          const named = last.replace(/:(?:not|has)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, "");
          if (!/[.#[]|^[a-z]/.test(named)) nameless.push(`${name}: ${selector.trim()}`);
        }
      }
    }
    expect(nameless).toEqual([]);
  });
});

/** Splits a selector where `at` matches outside any brackets. */
function outside(text: string, at: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if ("([".includes(char)) depth += 1;
    if (")]".includes(char)) depth -= 1;
    if (depth === 0 && at.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

describe("scrollbars", () => {
  it("never mix the standard properties with the custom bar", () => {
    // Since Chromium 121 a non-auto scrollbar-width or scrollbar-color turns ::-webkit-scrollbar
    // off for that element, which then gets the stock bar with arrows and a grey track.
    const sheets = css + backdropCss + controls;
    for (const match of sheets.matchAll(/scrollbar-width:\s*([\w-]+)/g)) expect(match[1]).toBe("none");
    expect(sheets).not.toMatch(/scrollbar-color:/);
  });

  it("paint the corner and resize grip instead of leaving Chromium's white square", () => {
    expect(css).toMatch(/::-webkit-scrollbar-corner\s*{[^}]*background: transparent/);
    expect(css).toMatch(/::-webkit-resizer\s*{/);
  });
});

describe("renderer controls", () => {
  const renderer = new URL("../src/renderer/", import.meta.url);

  it("keeps native JSX controls and button variants in one module", () => {
    const violations: string[] = [];
    for (const name of readdirSync(renderer, { encoding: "utf8", recursive: true })) {
      if (!name.endsWith(".tsx") || name === "controls.tsx") continue;
      const source = readFileSync(new URL(name, renderer), "utf8");
      // Ignore references to HTML tags in explanatory comments.
      const jsx = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      if (/<(?:button|select|input|textarea)(?:\s|>|\/)/.test(jsx) ||
          /className="(?:btn|send-button|icon-button|segmented-option|switch)(?:\s|")/.test(jsx)) {
        violations.push(name);
      }
    }
    expect(violations).toEqual([]);
  });

  it("styles all public action variants and shares the primary fill with Send", () => {
    const selectors = {
      secondary: ".btn",
      primary: ".btn.primary",
      ghost: ".btn.ghost",
      link: ".btn.link",
      danger: ".btn.danger",
      "danger-ghost": ".btn.danger-ghost",
    } satisfies Record<ButtonVariant, string>;
    for (const selector of Object.values(selectors)) expect(controls).toContain(selector);
    expect(controls).toMatch(/\.btn\.primary,\s*\.send-button\s*\{[^}]*background-color: var\(--action\)/);
    const start = controls.indexOf("@media (prefers-color-scheme: dark)");
    const darkControls = tokens(controls.slice(start, controls.indexOf("\n}\n", start)));
    for (const fill of [resolve(light, "--accent"), resolve(darkControls, "--action")]) {
      expect(contrast(fill, [255, 255, 255])).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("backdrop", () => {
  it("avoids CSS mask-image on .chat-backdrop and drops masked blur layers in full-blur mode", () => {
    const backdropBlock = backdropCss.slice(
      backdropCss.indexOf(".chat-backdrop {"),
      backdropCss.indexOf("}", backdropCss.indexOf(".chat-backdrop {")),
    );
    expect(backdropBlock).not.toMatch(/mask-image:/);
    expect(backdropCss).toMatch(
      /\.panes\[data-backdrop="true"\]\[data-backdrop-blur="full"\] :is\(\[data-scrim\], \.thread-scrim, \.workflow-inner:has\(> \.workflow-run\)\)::before\s*\{\s*content:\s*none;/,
    );
  });
});
