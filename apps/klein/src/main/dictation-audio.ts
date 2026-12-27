import { join } from "node:path";
import { DICTATION_SECONDS } from "../shared/dictation.js";

// Work against the same device throughout a recording, even if headphones
// become the default halfway through it. Never touch mute or input gain.
interface Output {
  initial: number[];
  read(): Promise<number[]>;
  write(levels: number[]): Promise<void>;
  close?(): void;
}

async function openOutput(): Promise<Output | undefined> {
  if (process.platform === "linux") {
    // PipeWire's PulseAudio server and PulseAudio both support a single
    // connection for the entire fade. Keep the raw, per-channel levels.
    const { PulseAudio } = await import("pulseaudio.js");
    const server = process.env.PULSE_SERVER;
    // Never turn down an unrelated local output when playback is remote.
    if (server && !server.startsWith("unix:/") && !server.startsWith("/")) return;
    const runtime = process.env.XDG_RUNTIME_DIR;
    const socket = server ? server.replace(/^unix:/, "") : runtime && join(runtime, "pulse/native");
    const pulse = new PulseAudio({ name: "Klein" }, undefined, socket);
    const close = () => { void pulse.disconnect().catch(() => {}); };
    pulse.on("error", close);
    try {
      await pulse.connect();
      const { index, volume, mute } = await pulse.getSinkInfo();
      if (mute) {
        close();
        return;
      }
      return {
        initial: volume.current,
        read: async () => (await pulse.getSinkInfo(index)).volume.current,
        write: levels => pulse.setSinkVolume(levels, index),
        close,
      };
    } catch {
      close();
      return;
    }
  }
  if (process.platform === "darwin" || process.platform === "win32") {
    const { AudioDevice } = await import("@touchifyapp/volumecontrol");
    const device = AudioDevice.fromDefault();
    if (device.isMute()) return;
    return {
      initial: [device.getVol()],
      read: async () => [device.getVol()],
      write: async levels => device.setVol(levels[0]!),
    };
  }
}

const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** A single writer so a fast stop/restart reverses the fade from its current level. */
export class DictationAudio {
  private recording = false;
  private pending = Promise.resolve();
  private output?: Output;
  private last: number[] = [];
  private limit?: NodeJS.Timeout;

  constructor(private readonly open = openOutput) {}

  setRecording(recording: boolean): Promise<void> {
    if (this.recording === recording) return this.pending;
    this.recording = recording;
    clearTimeout(this.limit);
    // Independent of the renderer timer in case a recording window hangs.
    if (recording) this.limit = setTimeout(() => this.setRecording(false), DICTATION_SECONDS * 1000);
    this.pending = this.pending.then(() => this.fade(recording));
    return this.pending;
  }

  private release() {
    this.output?.close?.();
    delete this.output;
  }

  private async fade(down: boolean) {
    if (this.recording !== down) return;
    try {
      if (!this.output && down) {
        const output = await this.open();
        if (!output) return;
        this.output = output;
        this.last = output.initial;
      }
      const output = this.output;
      if (!output) return;
      const start = this.last;
      // 60% of the volume control is about -13 dB on PulseAudio's cubic scale.
      const end = down ? output.initial.map(level => Math.round(level * 0.6)) : output.initial;
      const duration = down ? 230 : 350;
      let frame = performance.now();
      let elapsed = 0;
      while (!same(this.last, end)) {
        if (this.recording !== down) return;
        await new Promise(resolve => setTimeout(resolve, 16));
        if (this.recording !== down) return;
        if (!same(await output.read(), this.last)) {
          // The user moved the volume control. Their new setting wins.
          this.release();
          return;
        }
        if (this.recording !== down) return;
        // A stalled mixer should stretch the fade instead of skipping it.
        const now = performance.now();
        elapsed += Math.min(40, now - frame);
        frame = now;
        const t = Math.min(1, elapsed / duration);
        const ease = t * t * (3 - 2 * t);
        const next = start.map((v, i) => Math.round(v + (end[i]! - v) * ease));
        if (!same(this.last, next)) {
          await output.write(next);
          this.last = next;
        }
      }
      if (!down) this.release();
    } catch {
      // Missing audio services or a disconnected device must not break dictation.
      const output = this.output;
      try {
        if (output && same(await output.read(), this.last)) await output.write(output.initial);
      } catch { /* Device gone. */ }
      this.release();
    }
  }
}
