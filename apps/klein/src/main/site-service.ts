// The background service that serves Klein's Tailscale sites (site-server/main.ts),
// so they stay up whether or not Klein is running: a systemd user service on
// Linux (with lingering, it runs from boot without a login), a LaunchAgent on
// macOS. Klein copies the server script into userData/sites/server and runs it
// with its own binary as plain Node, so neither an update nor an AppImage's
// temporary mount pulls it out from under the service.

import { createConnection } from "node:net";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Runner } from "./site-hosts.js";

export const SERVICE_NAME = "klein-sites";
const LAUNCH_LABEL = "computer.yves.klein-sites";

export interface SiteServiceOptions {
  /** userData/sites: what it serves, and where the script copy lives. */
  root: string;
  /** dist/site-server.mjs, as Klein ships it. */
  script: string;
  /** The binary that runs it as Node: Klein's own (the AppImage file for an AppImage). */
  runtime: string;
  platform: NodeJS.Platform;
  run: Runner;
  /** Tests: where unit files go, and whether the port answers. */
  unitDir?: string;
  ready?: (port: number) => Promise<boolean>;
}

export class SiteServiceError extends Error {}

/** systemd quoting for one ExecStart word. */
function quote(word: string): string {
  return `"${word.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function systemdUnit(runtime: string, script: string, root: string, port: number): string {
  return [
    "[Unit]",
    "Description=Klein Sites: serves the Tailscale sites published from Klein",
    "After=network.target",
    "",
    "[Service]",
    "Environment=ELECTRON_RUN_AS_NODE=1",
    `ExecStart=${[runtime, script, "--root", root, "--port", String(port)].map(quote).join(" ")}`,
    "Restart=always",
    "RestartSec=3",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function launchAgent(runtime: string, script: string, root: string, port: number): string {
  const args = [runtime, script, "--root", root, "--port", String(port)].map((arg) => `    <string>${xml(arg)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
`;
}

function portAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });
}

async function writeIfChanged(path: string, content: string): Promise<boolean> {
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current === content) return false;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, content);
  await rename(`${path}.tmp`, path);
  return true;
}

export class SiteService {
  readonly #options: SiteServiceOptions;

  constructor(options: SiteServiceOptions) {
    this.#options = options;
  }

  get #scriptCopy(): string {
    return join(this.#options.root, "server", "site-server.mjs");
  }

  #unitPath(): string {
    const { platform, unitDir } = this.#options;
    if (unitDir !== undefined) return join(unitDir, platform === "darwin" ? `${LAUNCH_LABEL}.plist` : `${SERVICE_NAME}.service`);
    if (platform === "darwin") return join(homedir(), "Library", "LaunchAgents", `${LAUNCH_LABEL}.plist`);
    const config = process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config");
    return join(config, "systemd", "user", `${SERVICE_NAME}.service`);
  }

  async #must(command: string, args: string[], what: string): Promise<void> {
    const result = await this.#options.run(command, args, { timeoutMs: 30_000 });
    if (result.code !== 0) {
      const said = `${result.stderr}\n${result.stdout}`.trim();
      throw new SiteServiceError(`${what}${said ? `: ${said}` : ` (exit ${result.code})`}`);
    }
  }

  /** Installs (or updates) the service, starts it, and waits for it to answer on `port`. */
  async ensure(port: number): Promise<void> {
    const { platform, runtime, root } = this.#options;
    if (platform !== "linux" && platform !== "darwin") {
      throw new SiteServiceError("Tailscale sites need a background service, which Klein can set up on Linux and macOS only. Publish to Cloudflare or GitHub instead.");
    }
    // The script the service runs: Klein's current one, outside the app bundle.
    const script = await readFile(this.#options.script, "utf8");
    const scriptChanged = await writeIfChanged(this.#scriptCopy, script);
    const unit = platform === "darwin" ? launchAgent(runtime, this.#scriptCopy, root, port) : systemdUnit(runtime, this.#scriptCopy, root, port);
    const unitChanged = await writeIfChanged(this.#unitPath(), unit);
    const changed = scriptChanged || unitChanged;
    if (platform === "linux") {
      if (unitChanged) await this.#must("systemctl", ["--user", "daemon-reload"], "systemd didn't reload Klein's site service");
      await this.#must("systemctl", ["--user", "enable", `${SERVICE_NAME}.service`], "systemd didn't enable Klein's site service");
      await this.#must("systemctl", ["--user", changed ? "restart" : "start", `${SERVICE_NAME}.service`], "systemd didn't start Klein's site service");
    } else {
      const domain = `gui/${process.getuid?.() ?? 501}`;
      if (changed) await this.#options.run("launchctl", ["bootout", `${domain}/${LAUNCH_LABEL}`], { timeoutMs: 30_000 }).catch(() => undefined);
      const loaded = await this.#options.run("launchctl", ["print", `${domain}/${LAUNCH_LABEL}`], { timeoutMs: 30_000 });
      if (loaded.code !== 0) await this.#must("launchctl", ["bootstrap", domain, this.#unitPath()], "launchd didn't start Klein's site service");
    }
    const ready = this.#options.ready ?? portAnswers;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      if (await ready(port)) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new SiteServiceError(
      platform === "linux"
        ? `Klein's site service didn't come up on port ${port}. \`journalctl --user -u ${SERVICE_NAME}\` says why.`
        : `Klein's site service didn't come up on port ${port}.`,
    );
  }

  /** Stops and removes the service: no Tailscale site is left to serve. */
  async remove(): Promise<void> {
    const { platform, run } = this.#options;
    if (platform === "linux") {
      await run("systemctl", ["--user", "disable", "--now", `${SERVICE_NAME}.service`], { timeoutMs: 30_000 }).catch(() => undefined);
      await rm(this.#unitPath(), { force: true });
      await run("systemctl", ["--user", "daemon-reload"], { timeoutMs: 30_000 }).catch(() => undefined);
    } else if (platform === "darwin") {
      await run("launchctl", ["bootout", `gui/${process.getuid?.() ?? 501}/${LAUNCH_LABEL}`], { timeoutMs: 30_000 }).catch(() => undefined);
      await rm(this.#unitPath(), { force: true });
    }
    await rm(join(this.#options.root, "server"), { recursive: true, force: true });
  }
}
