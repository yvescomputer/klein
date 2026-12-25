import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "../src/renderer/icons/index.js";

const { iconMarkup, ...rest } = icons;
const set = Object.entries(rest);
const paths = (markup: string) => [...markup.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]);

describe("Klein's icons", () => {
  it("draws every icon with a line or a dot that reads at the smallest size", () => {
    for (const [name, Icon] of set) {
      expect(Icon.drawing.line ?? Icon.drawing.dot, name).toBeTruthy();
      expect(renderToStaticMarkup(<Icon size={12} />), name).toMatch(/class="ki-(line|dot)"/);
    }
  });

  it("only uses finished path data", () => {
    for (const [name, Icon] of set) for (const d of paths(renderToStaticMarkup(<Icon size={24} />))) expect(d, name).toMatch(/^M[MLHVCSQTAZmlhvcsqtaz\d\s.,-]+$/);
  });

  it("shows more detail as an icon grows", () => {
    const count = (size: number) => paths(renderToStaticMarkup(<icons.Bug size={size} />)).length;
    expect(count(18)).toBeGreaterThan(count(14));
  });

  it("is decoration unless it is given a name", () => {
    expect(renderToStaticMarkup(<icons.Pin />)).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(<icons.Pin aria-label="Pinned" />)).not.toContain("aria-hidden");
  });

  it("draws the same thing as markup", () => {
    expect(paths(iconMarkup(icons.Copy, 14))).toEqual(paths(renderToStaticMarkup(<icons.Copy size={14} />)));
  });
});
