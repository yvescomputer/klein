// Pictures, videos and pages of chats that run on a paired computer. Their
// files are there, so what a chat shows is fetched from it first.

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { join, posix, win32 } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { isVizId } from "../shared/visualizations.js";
import { isMediaType, MAX_MEDIA_BYTES } from "./media.js";
import { normalizeFingerprint } from "./tls-identity.js";

/** A page is read whole to be shown. */
const MAX_PAGE_BYTES = 32 * 1024 * 1024;
/** What is kept of other computers' media in all; the oldest go, and are fetched again when shown. */
const MAX_KEPT_BYTES = 1024 * 1024 * 1024;
/** A server that says nothing for this long isn't going to. */
const SILENCE_MS = 30_000;

/** Where a saved server is, and what proves each side to the other. */
export interface MediaServer {
  url: string;
  token: string;
  fingerprint?: string | undefined;
}

/** The folder inside Klein's own media that holds other computers'. */
export function remoteMediaRoot(root: string): string {
  return join(root, "remote");
}

/** The file another computer's page is kept in. It comes ready to show, unlike this computer's own. */
export function remotePagePath(root: string, id: string): string {
  return join(remoteMediaRoot(root), `${id}.page`);
}

/**
 * The folder and name of a file as the computer it is on writes them, which
 * may be another system than this one. `path` is taken relative to `cwd`.
 */
export function remoteFile(cwd: string, path: string): { cwd: string; path: string } | undefined {
  if (path === "" || path.includes("\0")) return undefined;
  const paths = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd) ? win32 : posix;
  const file = paths.resolve(cwd, path);
  const name = paths.basename(file);
  return name === "" ? undefined : { cwd: paths.dirname(file), path: name };
}

/** A TLS connection to the computer the certificate was pinned for. Nothing has been sent on it yet. */
async function pinnedSocket(host: string, port: number, fingerprint: string): Promise<TLSSocket> {
  const socket = tlsConnect({
    host,
    port,
    // The server signs its own certificate: the pin below is what is checked.
    rejectUnauthorized: false,
    ALPNProtocols: ["http/1.1"],
    ...(isIP(host) === 0 ? { servername: host } : {}),
  });
  socket.setTimeout(SILENCE_MS, () => socket.destroy(new Error("The computer didn't answer.")));
  await once(socket, "secureConnect");
  const presented = socket.getPeerCertificate().fingerprint256;
  if (typeof presented !== "string" || normalizeFingerprint(presented) !== normalizeFingerprint(fingerprint)) {
    socket.destroy();
    throw new Error("The server's certificate doesn't match the one it was paired with.");
  }
  return socket;
}

/** Asks a server for an item of a reply's media. */
export async function requestMedia(server: MediaServer, sessionId: string, id: string): Promise<IncomingMessage> {
  const url = new URL(server.url);
  const secure = url.protocol === "wss:";
  if (server.fingerprint !== undefined && !secure) throw new Error("A pinned server needs a wss:// address.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (secure ? 443 : 80));
  const options = {
    host,
    port,
    path: `${url.pathname.replace(/\/ws\/?$/, "")}/blobs/media/${encodeURIComponent(id)}?sessionId=${encodeURIComponent(sessionId)}`,
    headers: { host: url.host, authorization: `Bearer ${server.token}`, connection: "close" },
  };
  // The token only leaves once the certificate has been checked.
  const socket = server.fingerprint !== undefined ? await pinnedSocket(host, port, server.fingerprint) : undefined;
  return new Promise((resolve, reject) => {
    const request = (secure && socket === undefined ? httpsRequest : httpRequest)({
      ...options,
      ...(socket !== undefined ? { createConnection: () => socket } : {}),
    }, resolve);
    request.setTimeout(SILENCE_MS, () => request.destroy(new Error("The computer didn't answer.")));
    request.on("error", reject);
    request.end();
  });
}

/** Keeps other computers' media beside Klein's own, where the chat's media and frames are served from. */
export class RemoteMediaCache {
  readonly #root: string;
  readonly #maxBytes: number;
  readonly #loading = new Map<string, Promise<boolean>>();

  /** `root`: where Klein's own media is (userData/visualizations). */
  constructor(root: string, maxBytes = MAX_KEPT_BYTES) {
    this.#root = root;
    this.#maxBytes = maxBytes;
  }

  /** Makes `id` ready to show. False when its computer doesn't have it; rejects when it can't be asked. */
  load(id: string, ask: () => Promise<IncomingMessage>): Promise<boolean> {
    if (!isVizId(id)) return Promise.resolve(false);
    const pending = this.#loading.get(id);
    if (pending !== undefined) return pending;
    const loading = this.#load(id, ask).finally(() => this.#loading.delete(id));
    this.#loading.set(id, loading);
    return loading;
  }

  async #load(id: string, ask: () => Promise<IncomingMessage>): Promise<boolean> {
    const dir = remoteMediaRoot(this.#root);
    const record = join(dir, `${id}.media.json`);
    const page = remotePagePath(this.#root, id);
    for (const kept of [record, page]) if (await stat(kept).then(() => true, () => false)) return true;
    const response = await ask();
    const mime = (response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    const isPage = mime === "text/html";
    if (response.statusCode !== 200 || (!isPage && !isMediaType(mime))) {
      response.destroy();
      return false;
    }
    await mkdir(dir, { recursive: true });
    const part = join(dir, `${id}.${randomUUID()}.part`);
    try {
      await pipeline(response, atMost(isPage ? MAX_PAGE_BYTES : MAX_MEDIA_BYTES), createWriteStream(part));
      // The record goes last: it is what says that the file is whole.
      await rename(part, isPage ? page : join(dir, `${id}.media`));
      if (!isPage) await writeFile(record, JSON.stringify({ id, mime }));
    } finally {
      await rm(part, { force: true });
    }
    await this.#prune(id).catch(() => undefined);
    return true;
  }

  async #prune(latest: string): Promise<void> {
    const dir = remoteMediaRoot(this.#root);
    const files: { id: string; size: number; at: number }[] = [];
    for (const name of await readdir(dir)) {
      const id = /^(.+)\.(?:media|page)$/.exec(name)?.[1];
      const info = id === undefined ? undefined : await stat(join(dir, name)).catch(() => undefined);
      if (id !== undefined && info !== undefined) files.push({ id, size: info.size, at: info.mtimeMs });
    }
    files.sort((a, b) => Number(b.id === latest) - Number(a.id === latest) || b.at - a.at);
    let total = 0;
    for (const { id, size } of files) {
      total += size;
      if (total <= this.#maxBytes || id === latest) continue;
      for (const end of [".media.json", ".media", ".page"]) await rm(join(dir, id + end), { force: true });
    }
  }
}

function atMost(bytes: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      if (total > bytes) done(new Error("That file is too big to show here."));
      else done(null, chunk);
    },
  });
}
