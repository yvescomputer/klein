import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { startServer } from "@klein-kit/server";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ protocol: {} }));
import { mediaResponse } from "../src/main/media.js";
import { remoteFile, RemoteMediaCache, remoteMediaRoot, remotePagePath, requestMedia } from "../src/main/remote-media.js";
import { certFingerprint, createTlsIdentity } from "../src/main/tls-identity.js";
import { resolveVizUrl } from "../src/main/visualizations.js";

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });
async function temp() {
  const dir = await mkdtemp(join(tmpdir(), "klein-remote-media-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A computer that answers every request the same way, and remembers what it was asked. */
async function computer(status: number, headers: Record<string, string>, body: Buffer | string) {
  const asked: { url: string | undefined; token: string | undefined }[] = [];
  const server = createServer((request, response) => {
    asked.push({ url: request.url, token: request.headers.authorization });
    response.writeHead(status, headers).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
  return { asked, url, ask: (): Promise<IncomingMessage> => requestMedia({ url, token: "t" }, "chat 1", ID) };
}

describe("remoteFile", () => {
  it("finds a file as the computer it is on writes paths", () => {
    expect(remoteFile("/home/ada/app", "/tmp/shots/a.png")).toEqual({ cwd: "/tmp/shots", path: "a.png" });
    expect(remoteFile("/home/ada/app", "../shots/a.png")).toEqual({ cwd: "/home/ada/shots", path: "a.png" });
    expect(remoteFile("C:\\app", "shots\\a.png")).toEqual({ cwd: "C:\\app\\shots", path: "a.png" });
    expect(remoteFile("C:\\app", "D:/a.png")).toEqual({ cwd: "D:\\", path: "a.png" });
    expect(remoteFile("/home/ada/app", "")).toBeUndefined();
    expect(remoteFile("/home/ada/app", "a\0.png")).toBeUndefined();
  });
});

describe("requestMedia", () => {
  it("asks the paired computer it was pinned to, and tells no other the token", async () => {
    const tls = await createTlsIdentity();
    const lines: string[] = [];
    const server = await startServer({ port: 0, tls, log: (line) => lines.push(line) });
    cleanups.push(() => server.close());
    const asked = (fingerprint: string, token = server.token) => requestMedia({ url: server.url, token, fingerprint }, "nobody", ID);
    // 404 rather than 401: the token arrived. No session by that name.
    const answer = await asked(certFingerprint(tls.cert));
    expect([answer.statusCode, JSON.parse(await text(answer))]).toEqual([404, { error: "not found" }]);
    const refused = await asked(certFingerprint(tls.cert), "wrong");
    refused.resume();
    expect(refused.statusCode).toBe(401);
    await expect(asked("0".repeat(64))).rejects.toThrow(/certificate/);
    await expect(requestMedia({ url: "ws://127.0.0.1:1/ws", token: "t", fingerprint: "0".repeat(64) }, "s", ID)).rejects.toThrow(/wss/);
  });

  it("keeps the address's path prefix and escapes the session", async () => {
    const box = await computer(404, {}, "");
    (await requestMedia({ url: box.url.replace("/ws", "/klein/ws"), token: "t" }, "a&b", ID)).resume();
    expect(box.asked).toEqual([{ url: `/klein/blobs/media/${ID}?sessionId=a%26b`, token: "Bearer t" }]);
  });
});

describe("RemoteMediaCache", () => {
  it("fetches a picture once, and serves it under its own address", async () => {
    const root = await temp();
    const box = await computer(200, { "content-type": "image/png" }, png);
    const cache = new RemoteMediaCache(root);
    expect(await Promise.all([cache.load(ID, box.ask), cache.load(ID, box.ask)])).toEqual([true, true]);
    expect(await new RemoteMediaCache(root).load(ID, box.ask)).toBe(true);
    expect(box.asked).toHaveLength(1);
    const request = new Request(`klein-media://files/${ID}`, { headers: { range: "bytes=2-5" } });
    expect((await mediaResponse(root, request)).status).toBe(404);
    const response = await mediaResponse(remoteMediaRoot(root), request);
    expect([response.status, response.headers.get("content-type")]).toEqual([206, "image/png"]);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png.subarray(2, 6));
  });

  it("keeps a page as it came, apart from this computer's own", async () => {
    const root = await temp();
    const box = await computer(200, { "content-type": "text/html; charset=utf-8" }, "<!doctype html>theirs");
    expect(await new RemoteMediaCache(root).load(ID, box.ask)).toBe(true);
    const url = `klein-viz://v/${ID}`;
    expect(await resolveVizUrl({ root, fonts: root }, url)).toEqual({ kind: "remote-page", path: remotePagePath(root, ID) });
    expect(await readFile(remotePagePath(root, ID), "utf8")).toBe("<!doctype html>theirs");
    await writeFile(join(root, `${ID}.html`), "ours");
    expect(await resolveVizUrl({ root, fonts: root }, url)).toEqual({ kind: "page", path: join(root, `${ID}.html`) });
  });

  it("keeps nothing of what isn't there, isn't media, or breaks off, and can ask again", async () => {
    const root = await temp();
    const cache = new RemoteMediaCache(root);
    expect(await cache.load(ID, (await computer(404, { "content-type": "application/json" }, "{}")).ask)).toBe(false);
    expect(await cache.load(ID, (await computer(200, { "content-type": "application/javascript" }, "x")).ask)).toBe(false);
    await expect(cache.load(ID, () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    await expect(cache.load(ID, async () => {
      const response = await (await computer(200, { "content-type": "image/png", "content-length": "99" }, png)).ask();
      return response;
    })).rejects.toThrow();
    expect(await readdir(remoteMediaRoot(root)).catch(() => [])).toEqual([]);
    expect(await cache.load("../../etc/passwd", () => Promise.reject(new Error("asked")))).toBe(false);
    expect(await cache.load(ID, (await computer(200, { "content-type": "image/png" }, png)).ask)).toBe(true);
  });

  it("lets the oldest go past its limit, never the newest", async () => {
    const root = await temp();
    await mkdir(remoteMediaRoot(root), { recursive: true });
    const cache = new RemoteMediaCache(root, png.length + 1);
    const box = await computer(200, { "content-type": "image/png" }, png);
    await cache.load(OTHER, box.ask);
    await cache.load(ID, box.ask);
    expect((await readdir(remoteMediaRoot(root))).sort()).toEqual([`${ID}.media`, `${ID}.media.json`]);
  });
});
