import { afterEach, describe, expect, it, vi } from "vitest";
import { createPigmentSound } from "../src/renderer/pigment-sound.js";

/** Enough of Web Audio to build the score on, remembering what was asked of it. */
function fakeAudio() {
  const gains: { gain: ReturnType<typeof param> }[] = [];
  const close = vi.fn(async () => {});
  function param() {
    return {
      value: 0, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn((_: number, at: number) => { if (!(at >= 0)) throw new Error(`Bad time ${at}`); }),
      // The real one throws at zero, which silences everything after it.
      exponentialRampToValueAtTime: vi.fn((value: number, at: number) => { if (!(value > 0) || !(at >= 0)) throw new RangeError(`Bad ramp to ${value} at ${at}`); }),
    };
  }
  const node = () => ({
    connect: vi.fn(), start: vi.fn(), stop: vi.fn(), type: "", buffer: null, loop: false, gain: param(), frequency: param(), detune: param(), pan: param(), Q: param(),
    threshold: param(), ratio: param(), attack: param(), release: param(),
  });
  class Context {
    currentTime = 0;
    sampleRate = 100;
    destination = {};
    close = close;
    createGain() { const made = node(); gains.push(made); return made; }
    createOscillator = node;
    createBufferSource = node;
    createBiquadFilter = node;
    createStereoPanner = node;
    createConvolver = node;
    createDynamicsCompressor = node;
    createBuffer(_: number, length: number) { return { getChannelData: () => new Float32Array(length) }; }
  }
  vi.stubGlobal("AudioContext", Context);
  return { master: () => gains[0]!.gain, close };
}

describe("the opening's sound", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("does without where there is no audio device", () => {
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("No device"); } });
    expect(createPigmentSound(false)).toBeNull();
  });

  it("schedules every part of the score", () => {
    fakeAudio();
    const sound = createPigmentSound(false)!;
    expect(() => {
      sound.rise(6.4);
      sound.reveal();
      sound.land();
      sound.plough(1, -1);
      sound.plough(0, 1);
      sound.settle();
    }).not.toThrow();
  });

  it("starts silent when muted, comes back when asked, and lets go of the device", () => {
    vi.useFakeTimers();
    const { master, close } = fakeAudio();
    vi.stubGlobal("window", globalThis);
    const sound = createPigmentSound(true)!;
    expect(master().value).toBe(0);
    sound.mute(false);
    expect(master().setTargetAtTime.mock.lastCall?.[0]).toBeGreaterThan(0);
    sound.stop();
    expect(master().setTargetAtTime.mock.lastCall?.[0]).toBe(0);
    vi.advanceTimersByTime(3000);
    expect(close).toHaveBeenCalledOnce();
  });
});
