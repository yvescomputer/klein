import { describe, expect, it } from "vitest";
import { promptTitle, titleFrom } from "../src/shared/title.js";

describe("titleFrom", () => {
  it("makes one line of a prompt", () => {
    expect(titleFrom("\n\n  fix the build\n  and the tests  ")).toBe("fix the build and the tests");
  });

  it("cuts at 64 characters without splitting an emoji", () => {
    const text = `${"a".repeat(63)}😀 and more`;
    expect(titleFrom(text)).toBe(`${"a".repeat(63)}😀…`);
    expect(titleFrom(text)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(titleFrom("a".repeat(64))).toBe("a".repeat(64));
  });
});

describe("promptTitle", () => {
  it("prefers what was typed, then a file, then a quoted reply", () => {
    expect(promptTitle("why?", [{ name: "shot.png" }], ["reply"])).toBe("why?");
    expect(promptTitle("", [{ name: "shot.png" }], ["reply"])).toBe("shot.png");
    expect(promptTitle(" ", [], ["the\nreply"])).toBe("the reply");
    expect(promptTitle("")).toBe("Attachment");
  });
});
