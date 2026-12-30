// The window's side of remote control: the setting, who is in, and the viewer
// of a paired computer's screen. These channels exist only in Klein's own
// window. No tool, paired device or settings patch reaches them.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createScreenHost } from "@klein-kit/computer";
import type { ScreenHost, ScreenHostOptions } from "@klein-kit/computer";
import type { RemoteChannel } from "@klein-kit/server";
import { decodeFrame, type RemoteClientMessage, type RemoteEvent, type RemoteFrame, type RemoteLogEntry, type RemoteOpenRequest } from "../shared/remote.js";
import type { AccessLevel, PairedAccess } from "../shared/machines.js";
import type { RemoteControls } from "./remote-control.js";
import { writeAtomicAsync } from "./store.js";

/** When and which device, in a small file of its own. */
export function remoteLog(file: string) {
  let writing: Promise<unknown> = Promise.resolve();
  return {
    read(): RemoteLogEntry[] {
      try {
        const saved = JSON.parse(readFileSync(file, "utf8")) as unknown;
        return Array.isArray(saved)
          ? saved.filter((entry): entry is RemoteLogEntry => typeof entry?.at === "number" && typeof entry.device === "string" && typeof entry.screen === "string")
          : [];
      } catch {
        return [];
      }
    },
    write(entries: RemoteLogEntry[]): void {
      const text = JSON.stringify(entries);
      mkdirSync(dirname(file), { recursive: true });
      // One after the other, or an older one could land last.
      writing = writing.then(() => writeAtomicAsync(file, `${file}.bak`, text)).catch(() => console.warn("klein remote control: could not save the log."));
    },
  };
}

/** Another computer's screens this window shows, by the id the window made up. */
export class RemoteViewers {
  readonly #open = new Map<string, RemoteChannel | null>();

  constructor(
    private readonly controls: () => RemoteControls,
    private readonly emit: (event: RemoteEvent) => void,
    private readonly frame: (frame: RemoteFrame) => void,
  ) {}

  async open({ viewer, computer, handoff, viewOnly }: RemoteOpenRequest): Promise<void> {
    if (typeof viewer !== "string" || !viewer || this.#open.has(viewer)) throw new Error("This screen is already open.");
    // null: asked for, and closed meanwhile once it's gone again.
    this.#open.set(viewer, null);
    let channel: RemoteChannel;
    try {
      channel = await this.controls().view(String(computer), {
        ...(typeof handoff === "string" ? { handoff } : {}), viewOnly: viewOnly === true,
      });
    } catch (error) {
      this.#open.delete(viewer);
      throw error;
    }
    if (!this.#open.has(viewer)) return channel.close();
    this.#open.set(viewer, channel);
    channel.start({
      video: (bytes) => {
        const frame = decodeFrame(viewer, bytes);
        if (frame) this.frame(frame);
      },
      message: (message) => this.emit({ type: "message", viewer, message }),
      end: (reason, message) => {
        this.#open.delete(viewer);
        this.emit({ type: "message", viewer, message: { t: "end", reason, ...(message !== undefined ? { message } : {}) } });
      },
      // Acks pace it: the window sends one per frame it has drawn.
      buffered: () => 0,
    });
  }

  send(viewer: string, message: RemoteClientMessage): void {
    if (message === null || typeof message !== "object" || typeof message.t !== "string") return;
    this.#open.get(viewer)?.message(message);
  }

  close(viewer: string): void {
    const channel = this.#open.get(viewer);
    this.#open.delete(viewer);
    channel?.close();
  }

  /** The window went away or loaded again: nobody looks any more. */
  closeAll(): void {
    for (const viewer of [...this.#open.keys()]) this.close(viewer);
  }
}

/** ipcMain, or the session host's WorkspaceHandlers. */
interface Handlers {
  handle(channel: string, listener: (event: unknown, data: any) => unknown): void;
  on(channel: string, listener: (event: unknown, data: any) => void): unknown;
}

/** What paired devices may do here (paired-access.ts). */
interface AccessControl {
  get: () => PairedAccess;
  set: (level: AccessLevel) => Promise<void>;
}

export function registerRemoteIpc(ipc: Handlers, controls: () => RemoteControls, viewers: RemoteViewers, access: AccessControl): void {
  const overview = async () => ({ ...await controls().overview(), access: access.get() });
  ipc.handle("remote:overview", overview);
  ipc.handle("remote:set-access", async (_event, { level }: { level: AccessLevel }) => {
    await access.set(level);
    return overview();
  });
  ipc.handle("remote:permissions", async () => {
    await controls().requestPermissions();
    return overview();
  });
  ipc.handle("remote:stop", (_event, { id }: { id?: unknown }) => controls().stop(typeof id === "string" ? id : undefined));
  ipc.handle("remote:computers", () => controls().peers());
  ipc.handle("remote:open", (_event, request: RemoteOpenRequest) => viewers.open(request));
  ipc.on("remote:close", (_event, { viewer }: { viewer: string }) => viewers.close(String(viewer)));
  ipc.on("remote:send", (_event, { viewer, message }: { viewer: string; message: RemoteClientMessage }) => {
    try {
      viewers.send(String(viewer), message);
    } catch {
      // What failed could quote what was typed.
      console.warn("klein remote control: a screen didn't take a message.");
    }
  });
}

/**
 * What runs this computer's screen. KLEIN_SCREEN_HOST names a module with a
 * `createScreenHost()` instead, so an app run from source can be tried
 * without anyone's real screen; an installed Klein ignores it.
 */
export async function loadScreenHost(options: ScreenHostOptions, packaged: boolean, env = process.env): Promise<ScreenHost | undefined> {
  const stand = env["KLEIN_SCREEN_HOST"];
  if (stand && !packaged) {
    const module = await import(pathToFileURL(stand).href) as { createScreenHost: () => ScreenHost };
    return module.createScreenHost();
  }
  return createScreenHost(options);
}
