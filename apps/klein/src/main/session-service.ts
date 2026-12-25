// Private transport between the Linux window and its workspace owner. There is
// no TCP listener or renderer access to the control messages. The service has
// its own Electron instance lock, acquired before it removes a stale socket.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { deserialize, serialize } from "node:v8";

export function workspaceSocket(profile: string): string {
  // AF_UNIX paths are short. Don't put the profile path itself in the name.
  const id = createHash("sha256").update(profile).digest("hex").slice(0, 32);
  const dir = join("/tmp", `klein-${process.getuid!()}-${id}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o077) !== 0) {
    throw new Error("Klein needs a private session socket directory.");
  }
  return join(dir, "workspace.sock");
}

type Dispatch = (method: string, data: any) => unknown;
type Packet =
  | { method: string; data: unknown; id?: number }
  | { id: number; result?: unknown; error?: string };

const MAX_PACKET = 256 * 1024 * 1024;

/** Ordered, full duplex calls and events. Preserve typed arrays, Maps and undefined. */
export class WorkspaceLink {
  #next = 0;
  #pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  readonly closed: Promise<void>;

  constructor(private readonly socket: Socket, private readonly dispatch: Dispatch) {
    this.closed = new Promise((resolve) => socket.once("close", () => {
      for (const entry of this.#pending.values()) entry.reject(new Error("Klein disconnected from the workspace."));
      this.#pending.clear();
      resolve();
    }));
    socket.on("error", () => socket.destroy());
    let frame = Buffer.alloc(4);
    let header = true;
    let offset = 0;
    socket.on("data", (chunk: Buffer) => {
      try {
        let start = 0;
        while (start < chunk.length) {
          const n = chunk.copy(frame, offset, start);
          offset += n;
          start += n;
          if (offset !== frame.length) continue;
          if (header) {
            const size = frame.readUInt32BE();
            if (size === 0 || size > MAX_PACKET) throw new Error("Invalid workspace message size");
            frame = Buffer.allocUnsafe(size);
          } else {
            this.#receive(deserialize(frame) as Packet);
            frame = Buffer.alloc(4);
          }
          offset = 0;
          header = !header;
        }
      } catch {
        socket.destroy();
      }
    });
  }

  #receive(packet: Packet): void {
    if (!("method" in packet)) {
      const call = this.#pending.get(packet.id);
      this.#pending.delete(packet.id);
      if (packet.error !== undefined) call?.reject(new Error(packet.error));
      else call?.resolve(packet.result);
      return;
    }
    const { id, method, data } = packet;
    void Promise.resolve().then(() => this.dispatch(method, data)).then((result) => {
      if (id !== undefined) this.#write({ id, result });
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (id !== undefined && this.socket.writable) this.#write({ id, error: message });
      else console.warn("Klein workspace event failed.");
    });
  }

  #write(packet: Packet): void {
    if (!this.socket.writable) throw new Error("Workspace connection closed.");
    const body = serialize(packet);
    if (body.length > MAX_PACKET) throw new Error("Workspace message too large.");
    // Single length-prefixed write avoids doubling AF_UNIX write syscalls and
    // prevents splitting tiny packets (first streaming tokens) across two reads.
    const frame = Buffer.allocUnsafe(4 + body.length);
    frame.writeUInt32BE(body.length, 0);
    body.copy(frame, 4);
    this.socket.write(frame);
  }

  call<T>(method: string, data?: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = ++this.#next;
      this.#write({ method, data, id });
      this.#pending.set(id, { resolve, reject });
    });
  }

  send(method: string, data?: unknown): void {
    if (this.socket.writable) this.#write({ method, data });
  }

  end(): void {
    this.socket.end();
  }
}

export function listenForWindow(path: string, accept: (socket: Socket) => void): Promise<() => void> {
  rmSync(path, { force: true });
  const server = createServer(accept);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve(() => server.close()));
  });
}

export async function connectWorkspace(path: string, launch: () => void, dispatch: Dispatch): Promise<WorkspaceLink> {
  const deadline = Date.now() + 20_000;
  let started = false;
  let backoffMs = 5;
  for (;;) {
    try {
      return await new Promise<WorkspaceLink>((resolve, reject) => {
        const socket = connect(path);
        socket.once("error", reject);
        socket.once("connect", () => {
          socket.removeListener("error", reject);
          resolve(new WorkspaceLink(socket, dispatch));
        });
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
      if (Date.now() >= deadline) throw new Error("Timed out starting Klein’s background service.");
      if (!started) {
        launch();
        started = true;
      }
      await delay(backoffMs);
      backoffMs = Math.min(50, backoffMs * 2);
    }
  }
}

/** Only handlers explicitly registered by the app are forwarded. */
export class WorkspaceHandlers {
  readonly requests = new Map<string, (...args: any[]) => unknown>();
  readonly events = new Map<string, (...args: any[]) => unknown>();

  handle(channel: string, listener: (...args: any[]) => unknown): void {
    this.requests.set(channel, listener);
  }

  on(channel: string, listener: (...args: any[]) => unknown): void {
    this.events.set(channel, listener);
  }

  #inFlight = 0;

  get busy(): boolean {
    return this.#inFlight !== 0;
  }

  async invoke(channel: string, args: unknown[], event: boolean): Promise<unknown> {
    const listener = (event ? this.events : this.requests).get(channel);
    if (!listener) throw new Error("This action needs a newer Klein background service.");
    this.#inFlight++;
    try {
      return await listener(undefined, ...args);
    } finally {
      this.#inFlight--;
    }
  }
}
