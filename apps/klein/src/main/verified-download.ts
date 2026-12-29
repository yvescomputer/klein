import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface PinnedFile {
  url: string;
  /** Where it ends up. Only a whole, checked file ever has this name. */
  path: string;
  sha256: string;
  /** Its exact size, when known: a server that sends more is cut off. */
  bytes?: number;
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const size = (path: string) => stat(path).then((found) => found.size, () => 0);

/**
 * Downloads a pinned file next to its place and moves it there once its
 * SHA-256 matches. What an interrupted download already has stays in
 * `<path>.part`, and the next one goes on from there. `onBytes` hears how much
 * is there so far.
 */
export async function downloadVerified(file: PinnedFile, signal?: AbortSignal, onBytes?: (have: number) => void): Promise<void> {
  const part = `${file.path}.part`;
  for (;;) {
    const had = await size(part);
    try {
      await receive(file, part, had, signal, onBytes);
      break;
    } catch (error) {
      // A dropped connection goes on by itself for as long as each try gets further.
      if (signal?.aborted || error instanceof Refused || (await size(part)) <= had) throw error;
    }
  }
  if ((await sha256File(part)) !== file.sha256) {
    await rm(part, { force: true });
    throw new Error(`Checksum mismatch for ${file.url}`);
  }
  await rename(part, file.path);
}

/** Trying again right away wouldn't change this. */
class Refused extends Error {}

async function receive({ url, bytes }: PinnedFile, part: string, had: number, signal: AbortSignal | undefined, onBytes?: (have: number) => void): Promise<void> {
  if (bytes !== undefined && had === bytes) return;
  const response = await fetch(url, { ...(signal ? { signal } : {}), ...(had > 0 ? { headers: { Range: `bytes=${had}-` } } : {}) });
  // Nothing left to send: the checksum tells whether what is here is the file.
  if (response.status === 416 && had > 0) return void (await response.body?.cancel());
  if (!response.ok || !response.body) throw new Refused(`Cannot download ${url} (${response.status})`);
  // A server without ranges starts over, and so does the file.
  const resumed = response.status === 206;
  if (resumed && !response.headers.get("content-range")?.startsWith(`bytes ${had}-`)) {
    await response.body.cancel();
    throw new Refused(`Cannot resume ${url}`);
  }
  let have = resumed ? had : 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      have += chunk.length;
      if (bytes !== undefined && have > bytes) return done(new Refused(`${url} is larger than expected`));
      onBytes?.(have);
      done(null, chunk);
    },
  });
  await pipeline(response.body, count, createWriteStream(part, { flags: resumed ? "a" : "w" }), { ...(signal ? { signal } : {}) });
}
