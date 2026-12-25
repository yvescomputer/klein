import { describe, expect, it } from "vitest";
import { parseAnsi } from "../src/renderer/ansi.js";

const segments = (raw: string) => parseAnsi(raw).segments;
const text = (raw: string) => segments(raw).map((segment) => segment.text).join("");

describe("parseAnsi", () => {
  it("leaves plain output as one segment", () => {
    expect(segments("line 1\nline 2\n")).toEqual([{ text: "line 1\nline 2\n" }]);
  });

  it("turns SGR colors into styled segments and drops the codes", () => {
    expect(segments("\x1b[31mred\x1b[0m ok\n")).toEqual([{ text: "red", color: "red" }, { text: " ok\n" }]);
    expect(segments("\x1b[1;92mPASS\x1b[22m done\x1b[39m")).toEqual([
      { text: "PASS", color: "green", bold: true },
      { text: " done", color: "green" },
    ]);
    expect(segments("\x1b[38;5;3mwarn\x1b[m")).toEqual([{ text: "warn", color: "yellow" }]);
    expect(segments("\x1b[38;2;10;20;30mrgb\x1b[0m")).toEqual([{ text: "rgb" }]);
  });

  it("strips cursor moves, line clears, titles and stray control characters", () => {
    expect(text("\x1b[2K\x1b[1Gbuilding\x1b]0;title\x07 done\x1b(B\x07")).toBe("building done");
    expect(text("tab\tkept\n")).toBe("tab\tkept\n");
  });

  it("hides a sequence cut off at the end until the rest arrives", () => {
    expect(text("progress \x1b[3")).toBe("progress ");
    expect(text("link \x1b]8;;http")).toBe("link ");
  });

  it("shows a redrawn progress line's last state, keeping CRLF line ends", () => {
    expect(text("10%\r50%\r100%\ndone\r\n")).toBe("100%\ndone\n");
    expect(text("working 3/9\r")).toBe("working 3/9");
    expect(segments("\x1b[32m10%\r50%\x1b[0m\n")).toEqual([{ text: "50%", color: "green" }, { text: "\n" }]);
  });

  it("carries a style across pieces parsed one after another", () => {
    const first = parseAnsi("ok\n\x1b[33mwarn: one\n");
    expect(first.style).toEqual({ color: "yellow" });
    expect(parseAnsi("two\x1b[0m\nplain\n", first.style)).toEqual({
      segments: [{ text: "two", color: "yellow" }, { text: "\nplain\n" }],
      style: {},
    });
  });
});
