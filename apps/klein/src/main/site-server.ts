// Klein's own web server for sites served from this computer over Tailscale.
// It listens on 127.0.0.1 only; `tailscale serve` (or `funnel`) proxies
// https://<this computer>.ts.net:<port>/<site id>/ to http://127.0.0.1:<port>/<site id>/,
// and this serves the site's published folder: the same files, encrypted
// pages included, that Cloudflare or GitHub would get.

import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, sep } from "node:path";
import { isSiteId } from "../shared/sites.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
};

export interface SiteServerOptions {
  /** The published folder of a site served from this computer, or undefined if none by that id is. */
  folder(id: string): string | undefined;
}

/** What a request path names: the site, and the file path inside it ("" for its root). */
export function siteRequest(url: string): { id: string; rest: string[] } | undefined {
  let pathname: string;
  try {
    pathname = new URL(url, "http://127.0.0.1").pathname;
  } catch {
    return undefined;
  }
  let segments: string[];
  try {
    segments = pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
  } catch {
    return undefined;
  }
  const id = segments[0];
  if (id === undefined || !isSiteId(id)) return undefined;
  let rest = segments.slice(1);
  // tailscale serve hands the path on whole or without its mount point; either way the site's id leads.
  if (rest[0] === id) rest = rest.slice(1);
  if (rest.some((segment) => segment === ".." || segment === "." || segment.includes("/") || segment.includes("\\") || segment.includes("\0"))) {
    return undefined;
  }
  return { id, rest };
}

export class SiteServer {
  readonly #options: SiteServerOptions;
  #server: Server | undefined;
  #port: Promise<number> | undefined;

  constructor(options: SiteServerOptions) {
    this.#options = options;
  }

  /** Starts listening (on `preferred`, if it's free) and answers the port. */
  listen(preferred?: number): Promise<number> {
    this.#port ??= new Promise<number>((resolve, reject) => {
      const server = createServer((request, response) => void this.#handle(request, response));
      const start = (port: number, fallback: boolean) => {
        server.once("error", (error: NodeJS.ErrnoException) => {
          if (fallback && error.code === "EADDRINUSE") start(0, false);
          else reject(error);
        });
        server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
      };
      start(preferred ?? 0, preferred !== undefined && preferred !== 0);
      this.#server = server;
    });
    this.#port.catch(() => (this.#port = undefined));
    return this.#port;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    this.#port = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== "GET" && request.method !== "HEAD") return end(response, 405, "Method not allowed");
    const target = siteRequest(request.url ?? "/");
    const folder = target ? this.#options.folder(target.id) : undefined;
    if (!target || folder === undefined) return end(response, 404, "Not found");
    // A folder without its slash (the site's root included): relative links need one. The
    // address is the public one, which is the site's id and the path in it either way.
    const slashed = (request.url ?? "").split("?")[0]!.endsWith("/");
    const withSlash = `/${[target.id, ...target.rest].map(encodeURIComponent).join("/")}/`;
    if (target.rest.length === 0 && !slashed) {
      response.writeHead(308, { location: withSlash }).end();
      return;
    }
    if (target.rest.some((segment) => segment.startsWith(".") && segment !== ".well-known")) return end(response, 404, "Not found");
    let path = join(folder, ...target.rest);
    try {
      const root = await realpath(folder);
      let real = await realpath(path);
      let info = await stat(real);
      if (info.isDirectory()) {
        if (!slashed) {
          response.writeHead(308, { location: withSlash }).end();
          return;
        }
        path = join(real, "index.html");
        real = await realpath(path);
        info = await stat(real);
      }
      if (real !== root && !real.startsWith(root + sep)) return end(response, 404, "Not found");
      if (!info.isFile()) return end(response, 404, "Not found");
      response.writeHead(200, {
        "content-type": TYPES[extname(real).toLowerCase()] ?? "application/octet-stream",
        "content-length": info.size,
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      if (request.method === "HEAD") return void response.end();
      createReadStream(real).pipe(response);
    } catch {
      // A site's own 404 page, when it has one.
      try {
        const notFound = await realpath(join(folder, "404.html"));
        const info = await stat(notFound);
        response.writeHead(404, { "content-type": TYPES[".html"]!, "content-length": info.size, "cache-control": "no-cache" });
        if (request.method === "HEAD") return void response.end();
        createReadStream(notFound).pipe(response);
      } catch {
        end(response, 404, "Not found");
      }
    }
  }
}

function end(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" }).end(`${text}\n`);
}
