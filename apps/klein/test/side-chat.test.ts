import { describe, expect, it } from "vitest";
import { clampPlace, DEFAULT_PLACE, loadPlace, savePlace, SIDE_MARGIN } from "../src/renderer/side-chat-place.js";
import { sideTurns } from "../src/renderer/side-chat.js";
import type { TimelineItem } from "../src/renderer/timeline.js";

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("side chat place", () => {
  const box = { width: 400, height: 300 };
  const pane = { width: 1200, height: 800 };

  it("keeps the window wholly inside the pane", () => {
    expect(clampPlace({ right: -50, top: -20 }, box, pane)).toEqual({ right: SIDE_MARGIN, top: SIDE_MARGIN });
    expect(clampPlace({ right: 5000, top: 5000 }, box, pane)).toEqual({
      right: pane.width - box.width - SIDE_MARGIN,
      top: pane.height - box.height - SIDE_MARGIN,
    });
    expect(clampPlace({ right: 200, top: 100 }, box, pane)).toEqual({ right: 200, top: 100 });
  });

  it("holds the top-left corner in a pane too small for it", () => {
    expect(clampPlace({ right: 300, top: 300 }, box, { width: 300, height: 200 })).toEqual({
      right: SIDE_MARGIN,
      top: SIDE_MARGIN,
    });
  });

  it("opens where the last one was left, or in the default place", () => {
    const storage = memory();
    expect(loadPlace(storage)).toEqual(DEFAULT_PLACE);
    savePlace({ right: 240, top: 90 }, storage);
    expect(loadPlace(storage)).toEqual({ right: 240, top: 90 });
    storage.setItem("klein.side-chat.place", "{not json");
    expect(loadPlace(storage)).toEqual(DEFAULT_PLACE);
    storage.setItem("klein.side-chat.place", JSON.stringify({ right: "far", top: 3 }));
    expect(loadPlace(storage)).toEqual(DEFAULT_PLACE);
  });
});

describe("side chat turns", () => {
  const user = (id: string, text: string): TimelineItem => ({ kind: "user", id, text });
  const reply = (id: string, text: string, streaming = false): TimelineItem => ({ kind: "assistant", id, text, streaming });
  const tool: TimelineItem = {
    kind: "tool",
    id: "t1",
    toolId: "call-1",
    name: "Read",
    toolKind: "file_read",
    input: {},
    output: "",
    status: "success",
  };

  it("sets apart the answer a turn ends on from the work before it", () => {
    const turns = sideTurns([user("u1", "Why?"), reply("a1", "Let me look."), tool, reply("a2", "Because."), user("u2", "And?")]);
    expect(turns).toHaveLength(2);
    expect(turns[0]!.question?.text).toBe("Why?");
    expect(turns[0]!.work.map((item) => item.id)).toEqual(["a1", "t1"]);
    expect(turns[0]!.answer?.text).toBe("Because.");
    expect(turns[1]).toMatchObject({ work: [], answer: undefined });
  });

  it("has no answer while the turn is still working", () => {
    const [turn] = sideTurns([user("u1", "Why?"), reply("a1", "Let me look."), tool]);
    expect(turn!.answer).toBeUndefined();
    expect(turn!.work).toHaveLength(2);
  });

  it("keeps a notice from before any question", () => {
    const notice: TimelineItem = { kind: "notice", id: "n1", level: "error", message: "Couldn't start." };
    expect(sideTurns([notice])).toEqual([{ question: undefined, work: [notice], answer: undefined }]);
  });
});
