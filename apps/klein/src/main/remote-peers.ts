// The screens of computers this one is paired with, through their own Klein:
// for relaying to this computer's devices, and for the viewer in Settings.
import type { RemoteChannel, RemoteSink } from "@klein-kit/server";
import { parseRemoteComputer } from "@klein-kit/client";
import type { RemoteScreen } from "@klein-kit/client";
import { isSecureServerUrl } from "../shared/ipc.js";
import { REMOTE_SELF, type RemoteComputer } from "../shared/remote.js";
import type { ConnectionRegistry } from "./connections.js";
import { withDeadline } from "./deadline.js";
import type { PeerScreens } from "./remote-control.js";

const ASK_MS = 5_000;
/** A device's list doesn't wait longer than this for computers behind this one. */
const SOON_MS = 1_500;

/** A paired computer's open screen as a channel. Everything passes straight through, acks included, so the ends pace each other. */
export function screenChannel(screen: RemoteScreen): RemoteChannel {
  let ended = false;
  return {
    start(sink: RemoteSink) {
      screen.onVideo((frame) => sink.video(frame));
      screen.onMessage((message) => {
        if (message.t !== "end") return sink.message(message);
        ended = true;
        sink.end(message.reason, message.message);
      });
      screen.onClose(() => {
        if (!ended) sink.end("failed", "The connection to that computer was lost.");
        ended = true;
      });
    },
    message: (message) => screen.send(message),
    close() {
      if (ended) return;
      ended = true;
      // Its host lets go too when the socket closes; this is sooner.
      screen.send({ t: "release" });
      screen.close();
    },
  };
}

export class PairedScreens implements PeerScreens {
  readonly #connections: () => Pick<ConnectionRegistry, "require" | "list">;
  /** What each answered last. */
  readonly #known = new Map<string, RemoteComputer | undefined>();
  #asking: Promise<void> | undefined;

  constructor(connections: () => Pick<ConnectionRegistry, "require" | "list">) {
    this.#connections = connections;
  }

  #connected() {
    return this.#connections().list().filter(({ kind, status, url }) => kind === "remote" && status === "connected" && isSecureServerUrl(url ?? ""));
  }

  async #client(id: string) {
    const client = await this.#connections().require(id).client?.();
    return client?.serverCapabilities.has("remote-control") ? client : undefined;
  }

  name(id: string): string | undefined {
    return this.#connected().find((entry) => entry.id === id)?.label;
  }

  async list(): Promise<RemoteComputer[]> {
    await this.#ask();
    return this.#answers();
  }

  /**
   * For a list that another computer may have asked for. Two that are paired
   * with each other ask each other, so while this one is already asking, it
   * answers with what it knows instead of asking round in a circle.
   */
  async soon(): Promise<RemoteComputer[]> {
    if (!this.#asking) await Promise.race([this.#ask(), new Promise((resolve) => setTimeout(resolve, SOON_MS).unref())]);
    return this.#answers();
  }

  #answers(): RemoteComputer[] {
    return this.#connected().flatMap(({ id, label, fingerprint }) => {
      const own = this.#known.get(id);
      // The certificate this connection checked, not the one the other side says it has.
      return own ? [{ ...own, id, name: label, ...(fingerprint !== undefined ? { host: fingerprint } : {}) }] : [];
    });
  }

  #ask(): Promise<void> {
    return this.#asking ??= Promise.all(this.#connected().map(async ({ id }) => {
      this.#known.set(id, await this.#own(id).catch(() => undefined));
    })).then(() => { this.#asking = undefined; });
  }

  /** Its own screen only: what it relays is for its own devices, and could lead back here. */
  async #own(id: string): Promise<RemoteComputer | undefined> {
    const client = await this.#client(id);
    if (!client) return undefined;
    const { computers } = await withDeadline(client.request("remote.list", {}, { wait: false }), ASK_MS, "No answer.");
    // This goes on to the user's devices: nothing the other side makes up may spoil their list.
    const own = Array.isArray(computers) ? parseRemoteComputer(computers.find((computer) => computer?.id === REMOTE_SELF)) : undefined;
    return own?.unavailable === "off" ? undefined : own;
  }

  async open(id: string, { device, deviceId, display, viewOnly }: { device: string; deviceId?: string; display?: string; viewOnly: boolean }) {
    const name = this.name(id);
    const client = name === undefined ? undefined : await this.#client(id);
    if (!client || name === undefined) throw new Error("That computer isn't connected, or its Klein is too old.");
    const screen = await client.openRemoteScreen({
      computer: REMOTE_SELF, device, viewOnly, ...(deviceId !== undefined ? { deviceId } : {}), ...(display !== undefined ? { display } : {}),
    });
    const computer = parseRemoteComputer(screen.opened.computer) ?? { available: true };
    return { computer: { ...computer, id, name }, viewOnly, channel: screenChannel(screen) };
  }
}
