import { describe, expect, it } from "vitest";
import { buildComposerPayload, withContextItem, type ComposerContextItem } from "../src/renderer/composer-context.js";
import { isReference, toReference, withQuotes } from "../src/shared/references.js";

const reference: ComposerContextItem = { id: "r1", kind: "message-reference", text: "line one\nline two" };

describe("buildComposerPayload", () => {
  it("sends quoted replies to the agent but shows only what was typed", () => {
    expect(buildComposerPayload([reference], "  why?  ")).toEqual({
      text: "> line one\n> line two\n\nwhy?",
      attachments: [],
      shown: "why?",
      references: ["line one\nline two"],
    });
  });

  it("sends an annotation's comment under the passage it's about", () => {
    const annotation: ComposerContextItem = { id: "a1", kind: "message-reference", text: "release config", note: "why?" };
    expect(buildComposerPayload([annotation, reference], "fix both")).toEqual({
      text: "> release config\nComment: why?\n\n> line one\n> line two\n\nfix both",
      attachments: [],
      shown: "fix both",
      references: [{ text: "release config", note: "why?" }, "line one\nline two"],
    });
  });

  it("matches what the main process would send, so no expansion is recorded", () => {
    const annotation: ComposerContextItem = { id: "a1", kind: "message-reference", text: "a", note: "b" };
    const input = buildComposerPayload([annotation], "go");
    expect(input.text).toBe(withQuotes(input.shown ?? "", input.references ?? []));
  });

  it("shows an expanded command as it was typed", () => {
    const input = buildComposerPayload([], 'Use the "review" skill for this.\n\n<skill>…</skill>', "/review src ");
    expect(input.shown).toBe("/review src");
    expect(input.text).toMatch(/^Use the "review" skill/);
  });

  it("adds nothing when what was typed is what is sent", () => {
    expect(buildComposerPayload([], "hello")).toEqual({ text: "hello", attachments: [] });
  });
});

describe("withContextItem", () => {
  it("keeps one passage annotated two ways, but not the same annotation twice", () => {
    let items = withContextItem([], { kind: "message-reference", text: "passage", note: " first " });
    items = withContextItem(items, { kind: "message-reference", text: "passage", note: "first" });
    items = withContextItem(items, { kind: "message-reference", text: "passage" });
    expect(items.map((item) => (item.kind === "message-reference" ? item.note : undefined))).toEqual(["first", undefined]);
  });
});

describe("references", () => {
  it("stays a plain string without a comment, as transcripts always kept it", () => {
    expect(toReference("quoted", "  ")).toBe("quoted");
    expect(toReference("quoted", "note")).toEqual({ text: "quoted", note: "note" });
  });

  it("accepts strings and annotations from the renderer, nothing else", () => {
    expect(["a", { text: "b", note: "c" }, { text: "d" }, 4, null].filter(isReference)).toEqual([
      "a",
      { text: "b", note: "c" },
    ]);
  });
});
