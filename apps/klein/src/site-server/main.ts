// Klein's site server, built to dist/site-server.mjs. A systemd user service
// (or a macOS LaunchAgent) runs it with Klein's binary as plain Node
// (ELECTRON_RUN_AS_NODE=1), from a copy in userData/sites/server, so the
// Tailscale sites Klein published stay up whether or not Klein is running.
// `tailscale serve`/`funnel` proxy each site's address to it; serving a
// folder directly takes root (tailscale/tailscale#22117); proxying doesn't.
//
//   site-server.mjs --root <userData/sites> --port <port>
//
// It reads sites.json for every request, so a site Klein publishes or removes
// is served or gone at once, with no restart and nothing to tell it.

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SiteServer } from "../main/site-server.js";

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const root = option("root");
const port = Number(option("port"));
if (!root || !Number.isInteger(port) || port <= 0 || port > 65535) {
  process.stderr.write("usage: site-server.mjs --root <sites folder> --port <port>\n");
  process.exit(2);
}

let cache: { mtimeMs: number; ids: Set<string> } | undefined;

/** The ids of the sites Tailscale serves, from sites.json (read again only when it changed). */
function tailscaleSites(): Set<string> {
  const file = join(root!, "sites.json");
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return new Set();
  }
  if (cache?.mtimeMs === mtimeMs) return cache.ids;
  const ids = new Set<string>();
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { sites?: Array<{ id?: unknown; host?: unknown }> };
    for (const site of parsed.sites ?? []) {
      if (typeof site.id === "string" && (site.host === "tailnet" || site.host === "funnel")) ids.add(site.id);
    }
  } catch {
    // Mid-write: what it was.
    return cache?.ids ?? ids;
  }
  cache = { mtimeMs, ids };
  return ids;
}

const server = new SiteServer({ folder: (id) => (tailscaleSites().has(id) ? join(root!, id, "out") : undefined) });
server.listen(port).then(
  (bound) => {
    if (bound !== port) {
      // Tailscale points at this port: another one is no use. systemd tries again shortly.
      process.stderr.write(`port ${port} is taken\n`);
      process.exit(1);
    }
    process.stderr.write(`serving Klein's Tailscale sites from ${root} on 127.0.0.1:${port}\n`);
  },
  (error: unknown) => {
    process.stderr.write(`can't listen on 127.0.0.1:${port}: ${String(error)}\n`);
    process.exit(1);
  },
);
const stop = () => void server.close().then(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
