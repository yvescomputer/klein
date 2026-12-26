import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DictationAudio } from "../src/main/dictation-audio.js";
import { DICTATION_SECONDS } from "../src/shared/dictation.js";

function playback(initial = [80, 60]) {
  let levels = initial;
  const device = {
    initial,
    read: async () => levels,
    write: vi.fn(async (next: number[]) => { levels = next; }),
    close: vi.fn(),
  };
  const open = vi.fn(async () => device);
  const audio = new DictationAudio(open);
  return { audio, device, open, levels: () => levels, adjust: (value: number[]) => { levels = value; } };
}

describe("dictation playback volume", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("eases down and back over multiple frames without silencing or rebalancing channels", async () => {
    const { audio, levels, device } = playback([80, 60, 1, 0]);
    void audio.setRecording(true);
    await vi.advanceTimersByTimeAsync(115);
    expect(levels()[0]).toBeGreaterThan(48);
    expect(levels()[0]).toBeLessThan(80);
    await vi.advanceTimersByTimeAsync(150);
    expect(levels()).toEqual([48, 36, 1, 0]);
    const down = device.write.mock.calls.map(([v]) => v[0]!);
    expect(down.length).toBeGreaterThan(8);
    expect(down).toEqual([...down].sort((a, b) => b - a));
    void audio.setRecording(false);
    await vi.advanceTimersByTimeAsync(160);
    expect(levels()[0]).toBeGreaterThan(48);
    expect(levels()[0]).toBeLessThan(80);
    await vi.advanceTimersByTimeAsync(220);
    expect(levels()).toEqual(device.initial);
    expect(device.close).toHaveBeenCalledOnce();
  });

  it("reverses a partial fade and never takes a reduced level as the baseline", async () => {
    const { audio, levels, device, open } = playback();
    void audio.setRecording(true);
    await vi.advanceTimersByTimeAsync(140);
    const partial = levels()[0]!;
    void audio.setRecording(false);
    await vi.advanceTimersByTimeAsync(140);
    expect(levels()[0]).toBeGreaterThan(partial);
    void audio.setRecording(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(levels()).toEqual([48, 36]);
    expect(open).toHaveBeenCalledOnce();
    void audio.setRecording(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(levels()).toEqual(device.initial);
  });

  it.each([100, 600])("leaves manual adjustments at %i ms alone", async time => {
    const { audio, levels, adjust } = playback();
    void audio.setRecording(true);
    await vi.advanceTimersByTimeAsync(time);
    adjust([26, 32]);
    await vi.advanceTimersByTimeAsync(400);
    void audio.setRecording(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(levels()).toEqual([26, 32]);
  });

  it("restores even if the renderer never reports stop", async () => {
    const { audio, levels, device } = playback();
    void audio.setRecording(true);
    await vi.advanceTimersByTimeAsync(DICTATION_SECONDS * 1000 + 400);
    expect(levels()).toEqual(device.initial);
    expect(device.close).toHaveBeenCalledOnce();
  });

  it("handles unavailable mixers and recovers after a write fails", async () => {
    const { audio, open, levels, device } = playback();
    open.mockRejectedValueOnce(new Error("unavailable"));
    await audio.setRecording(true);
    await audio.setRecording(false);
    device.write.mockImplementationOnce(async () => { throw new Error("offline"); });
    void audio.setRecording(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(levels()).toEqual(device.initial);
    expect(device.close).toHaveBeenCalledOnce();
  });
});
