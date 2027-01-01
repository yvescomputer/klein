import { describe, expect, it } from "vitest";
import { missedOutput } from "../src/main/missed-output.js";
import type { TranscriptMessage } from "../src/shared/ipc.js";

const turn = (turnId: string, reply = true): TranscriptMessage[] => [
  { role: "user", text: "Ask", turnId }, ...(reply ? [{ role: "assistant" as const, text: "Answer", turnId }] : []),
];
const settled = (...settledTurnIds: string[]) => ({ id: "s", replay: "snapshot" as const, settledTurnIds });

describe("output missed while Klein was closed", () => {
  it("is none when the other computer replayed it", () => {
    expect(missedOutput({ id: "s", replay: "cursor", activeTurnId: "b" }, turn("a"), 12)).toBe(false);
  });

  it("is none when that computer restarted and the last reply is already here", () => {
    expect(missedOutput(settled("a", "b"), [...turn("a"), ...turn("b")], 12)).toBe(false);
    expect(missedOutput(settled("a"), turn("a"), undefined)).toBe(false);
  });

  it("is likely when a turn ended or started there since", () => {
    expect(missedOutput(settled("a", "b"), turn("a"), 12)).toBe(true);
    expect(missedOutput(settled("a", "b"), [...turn("a"), ...turn("b", false)], 12)).toBe(true);
    expect(missedOutput({ ...settled("a"), activeTurnId: "b" }, turn("a"), 12)).toBe(true);
  });

  it("can't be ruled out when that computer doesn't know of any turn", () => {
    expect(missedOutput(settled(), turn("a"), 12)).toBe(true);
    expect(missedOutput({ id: "s" }, turn("a"), undefined)).toBe(true);
  });
});
