import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git } from "./git.js";

/** Avatars older than this are fetched again, falling back to the stale copy. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 512 * 1024;

/** GitHub user and org names: letters, digits and single hyphens. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** The GitHub owner in an `origin` URL, in any of its usual spellings; undefined for other hosts. */
export function githubOwner(url: string): string | undefined {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git:\/\/|[^@/]+@)github\.com[:/]([^/]+)\/[^/]+?(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  const owner = match?.[1];
  return owner !== undefined && OWNER.test(owner) ? owner : undefined;
}

/**
 * Project icons: the GitHub avatar of whoever owns a project's `origin`,
 * as a data URL so the renderer's CSP never has to reach the network.
 * Kept on disk, so they show offline and cost one request a week per owner.
 */
export class Avatars {
  private readonly inflight = new Map<string, Promise<string | null>>();

  constructor(private readonly dir: string) {}

  async forProject(path: string): Promise<string | null> {
    const remote = await git(path, ["remote", "get-url", "origin"]).catch(() => "");
    const owner = githubOwner(remote);
    if (owner === undefined) return null;
    const key = owner.toLowerCase();
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.load(key).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    return pending;
  }

  private async load(owner: string): Promise<string | null> {
    const file = join(this.dir, `github-${owner}.png`);
    const cached = await stat(file).catch(() => undefined);
    if (cached && Date.now() - cached.mtimeMs < MAX_AGE_MS) return toDataUrl(await readFile(file));
    try {
      const response = await fetch(`https://github.com/${owner}.png?size=80`, {
        signal: AbortSignal.timeout(15_000),
      });
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || !type.startsWith("image/")) throw new Error(`avatar ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_BYTES) throw new Error("avatar too large");
      await mkdir(this.dir, { recursive: true });
      await writeFile(file, bytes);
      return toDataUrl(bytes);
    } catch {
      return cached ? toDataUrl(await readFile(file)) : null;
    }
  }
}

/** GitHub serves PNG or JPEG under the same path; sniff rather than trust the file name. */
function toDataUrl(bytes: Buffer): string {
  const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
  return `data:${type};base64,${bytes.toString("base64")}`;
}
