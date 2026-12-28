import { describe, expect, it } from "vitest";
import { promptHistory, recallStep, withEarlier } from "../src/renderer/prompt-history.js";
import type { TimelineItem } from "../src/renderer/timeline.js";

const user = (text: string): TimelineItem => ({ kind: "user", id: text, text });

describe("prompt history", () => {
  it("lists what was sent, oldest first, keeping a repeat once", () => {
    const items: TimelineItem[] = [
      user("first"),
      { kind: "assistant", id: "a", text: "ok", streaming: false },
      user("again"),
      user("again"),
      user("  "),
      user("last"),
    ];
    expect(promptHistory(items)).toEqual(["first", "again", "last"]);
  });

  it("walks back with Up and forward with Down, ending on an empty composer", () => {
    const history = ["first", "second", "third"];
    expect(recallStep(history, null, "older")).toEqual({ at: 0, text: "third" });
    expect(recallStep(history, 0, "older")).toEqual({ at: 1, text: "second" });
    expect(recallStep(history, 2, "older")).toBeUndefined();
    expect(recallStep(history, 2, "newer")).toEqual({ at: 1, text: "second" });
    expect(recallStep(history, 0, "newer")).toEqual({ at: null, text: "" });
    expect(recallStep(history, null, "newer")).toBeUndefined();
    expect(recallStep([], null, "older")).toBeUndefined();
  });

  it("goes on to the project's other chats after its own, without what it already has", () => {
    const own = ["first", "continue", "last"];
    const earlier = [{ text: "newest there" }, { text: "continue\n" }, { text: "oldest there" }];
    expect(withEarlier(own, earlier)).toEqual(["oldest there", "newest there", "first", "continue", "last"]);
    expect(withEarlier([], earlier)).toEqual(["oldest there", "continue\n", "newest there"]);
    expect(withEarlier(own, [])).toBe(own);
  });
});
