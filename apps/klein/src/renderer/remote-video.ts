// The picture of a remote screen: H.264 onto a canvas, each frame drawn as
// soon as it is decoded. A frame is acknowledged once it is drawn, or once
// it can't be, so the other computer never waits for one that won't come.
import type { RemoteFrame } from "../shared/remote.js";

export interface RemoteVideoEvents {
  drawn(seq: number): void;
  /** The decoder lost its place: it needs a keyframe. */
  lost(): void;
  /** The picture's size changed (or it has one now). */
  size(width: number, height: number): void;
}

/** "avc1.64002a", from the SPS a keyframe starts with (Annex B). */
export function avcCodec(data: Uint8Array): string | undefined {
  for (let i = 0; i + 6 < data.length && i < 1024; i++) {
    if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 1 || (data[i + 3]! & 31) !== 7) continue;
    return "avc1." + [...data.subarray(i + 4, i + 7)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return undefined;
}

export class RemoteVideo {
  #decoder: VideoDecoder | undefined;
  #codec: string | undefined;
  /** After a loss, everything up to the next keyframe is of no use. */
  #waiting = true;
  readonly #canvas: HTMLCanvasElement;
  readonly #events: RemoteVideoEvents;

  constructor(canvas: HTMLCanvasElement, events: RemoteVideoEvents) {
    this.#canvas = canvas;
    this.#events = events;
  }

  frame({ seq, keyframe, data }: RemoteFrame): void {
    if (keyframe) this.#configure(data);
    if (this.#waiting && !keyframe || !this.#decoder) return this.#events.drawn(seq);
    this.#waiting = false;
    try {
      this.#decoder.decode(new EncodedVideoChunk({ type: keyframe ? "key" : "delta", timestamp: seq, data }));
    } catch {
      this.#lost(seq);
    }
  }

  close(): void {
    const decoder = this.#decoder;
    this.#decoder = undefined;
    if (decoder && decoder.state !== "closed") decoder.close();
  }

  #configure(data: Uint8Array): void {
    const codec = avcCodec(data);
    if (!codec || (codec === this.#codec && this.#decoder?.state === "configured")) return;
    this.close();
    this.#codec = codec;
    const decoder: VideoDecoder = new VideoDecoder({
      output: (picture) => {
        if (this.#decoder === decoder) this.#draw(picture);
        picture.close();
        // Its timestamp is its number: it goes through the decoder unchanged.
        if (this.#decoder === decoder) this.#events.drawn(picture.timestamp);
      },
      error: () => { if (this.#decoder === decoder) this.#lost(); },
    });
    this.#decoder = decoder;
    decoder.configure({ codec, optimizeForLatency: true });
  }

  #lost(seq?: number): void {
    this.close();
    this.#codec = undefined;
    this.#waiting = true;
    if (seq !== undefined) this.#events.drawn(seq);
    this.#events.lost();
  }

  #draw(picture: VideoFrame): void {
    const { displayWidth: width, displayHeight: height } = picture;
    if (this.#canvas.width !== width || this.#canvas.height !== height) {
      this.#canvas.width = width;
      this.#canvas.height = height;
      this.#events.size(width, height);
    }
    this.#canvas.getContext("2d", { alpha: false })?.drawImage(picture, 0, 0);
  }
}
