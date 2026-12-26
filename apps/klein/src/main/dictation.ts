import { app, utilityProcess } from "electron";
import { join } from "node:path";
import { DICTATION_RATE, DICTATION_SECONDS } from "../shared/dictation.js";
import { prepareModels } from "./dictation-models.js";

export function microphoneAllowed(
  mainWindow: boolean, details: { isMainFrame: boolean; mediaType?: string; mediaTypes?: string[] },
): boolean {
  if (!mainWindow || !details.isMainFrame) return false;
  return details.mediaTypes !== undefined
    ? details.mediaTypes.length === 1 && details.mediaTypes[0] === "audio"
    : details.mediaType === "audio";
}

export class Dictation {
  private active?: AbortController;
  private readonly models = join(app.isPackaged ? process.resourcesPath : import.meta.dirname, "dictation-models");

  cancel() {
    this.active?.abort();
    delete this.active;
  }

  async prepare() {
    this.cancel();
    if (app.isPackaged) return;
    const task = new AbortController();
    this.active = task;
    try {
      await prepareModels(this.models, AbortSignal.any([task.signal, AbortSignal.timeout(600_000)]));
    } catch {
      throw new Error("Couldn't prepare dictation. Check your connection and free disk space.");
    } finally {
      if (this.active === task) delete this.active;
    }
  }

  async transcribe(samples: unknown) {
    if (!(samples instanceof Float32Array) || samples.length > DICTATION_SECONDS * DICTATION_RATE ||
        !samples.every(sample => Number.isFinite(sample))) throw new Error("Invalid recording.");
    if (samples.length < DICTATION_RATE / 4 || !samples.some(sample => Math.abs(sample) > 0.005)) return "";
    this.cancel();
    const worker = utilityProcess.fork(join(import.meta.dirname, "dictation-worker.cjs"), [], {
      serviceName: "Klein Dictation", stdio: "ignore",
    });
    const task = new AbortController();
    this.active = task;
    const signal = AbortSignal.any([task.signal, AbortSignal.timeout(180_000)]);
    try {
      return await new Promise<string>((resolve, reject) => {
        const fail = () => reject(new Error("Couldn't transcribe this recording. Try again."));
        signal.addEventListener("abort", fail, { once: true });
        worker.once("exit", () => signal.removeEventListener("abort", fail));
        worker.once("exit", fail);
        worker.once("error", fail);
        worker.once("message", text => typeof text === "string" ? resolve(text) : fail());
        worker.postMessage({ dir: this.models, samples });
      });
    } finally {
      worker.kill();
      if (this.active === task) delete this.active;
    }
  }
}
