import { describe, expect, it, vi } from "vitest";
import { Dictation, microphoneAllowed } from "../src/main/dictation.js";
import { DICTATION_RATE, DICTATION_SECONDS } from "../src/shared/dictation.js";

vi.mock("electron", () => ({ app: { isPackaged: false }, utilityProcess: { fork: vi.fn() } }));

describe("local dictation", () => {
  it("grants only audio checks and requests from the main window's top frame", () => {
    const top = { isMainFrame: true };
    expect(microphoneAllowed(true, { ...top, mediaType: "audio" })).toBe(true);
    expect(microphoneAllowed(true, { ...top, mediaTypes: ["audio"] })).toBe(true);
    expect(microphoneAllowed(false, { ...top, mediaTypes: ["audio"] })).toBe(false);
    expect(microphoneAllowed(true, { isMainFrame: false, mediaType: "audio" })).toBe(false);
    expect(microphoneAllowed(true, { ...top, mediaTypes: ["audio", "video"] })).toBe(false);
    expect(microphoneAllowed(true, { ...top, mediaType: "video" })).toBe(false);
    expect(microphoneAllowed(true, top)).toBe(false);
  });

  it("rejects malformed or oversized recordings and skips silence before inference", async () => {
    const dictation = new Dictation();
    for (const invalid of [[], new Float32Array([NaN]), new Float32Array(DICTATION_RATE * DICTATION_SECONDS + 1)]) {
      await expect(dictation.transcribe(invalid)).rejects.toThrow("Invalid recording");
    }
    expect(await dictation.transcribe(new Float32Array(DICTATION_RATE))).toBe("");
  });
});
