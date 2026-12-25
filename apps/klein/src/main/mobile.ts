import { hostname } from "node:os";
import { isTailscaleIpv4, startServer, tailscaleAddresses } from "@klein-kit/server";
import type { HostAddress, KleinServer, KleinServerOptions, SessionSource } from "@klein-kit/server";
import type { MobilePairing, MobileRoute, MobileStatus } from "../shared/ipc.js";
import { Backoff } from "./backoff.js";
import { certificateUsable, createTlsIdentity } from "./tls-identity.js";
import type { TlsIdentity } from "./tls-identity.js";
import { portableDocument } from "./viz-frame.js";

export interface MobileGatewayOptions {
  machine?: KleinServerOptions["machine"];
  pairedComputer?: KleinServerOptions["pairedComputer"];
  /** Lets paired devices control this computer's screen, once its owner turned that on. */
  remoteControl?: KleinServerOptions["remoteControl"];
  token: () => string;
  sessionSource?: SessionSource;
  projects: NonNullable<KleinServerOptions["suggestedProjects"]>;
  /** The port paired devices already know, if any. */
  preferredPort: () => number | undefined;
  rememberPort: (port: number) => void;
  /** Saved TLS identity; generated once and handed to `saveTls` when absent. */
  loadTls: () => TlsIdentity | undefined;
  saveTls: (tls: TlsIdentity) => void;
  /** Called whenever the server starts, stops, moves or connected devices change. */
  onStatus?: (status: MobileStatus) => void;
  /** This machine's Tailscale addresses (only `kind === "tailscale"` entries are used). Defaults to Tailscale interfaces. */
  addresses?: () => HostAddress[];
  /** This app's themes and pets, for paired devices to follow. */
  appearance?: KleinServerOptions["appearance"];
  petSheet?: KleinServerOptions["petSheet"];
  /** What belongs under replies, for paired devices to download. */
  media?: KleinServerOptions["media"];
  /** Allowed permission modes for paired devices; undefined means all four. */
  permissionModes?: () => KleinServerOptions["permissionModes"];
  /** Desktop settings exposed to paired devices via `settings.get` / `settings.update`. */
  settings?: KleinServerOptions["settings"];
  onSettingsChange?: KleinServerOptions["onSettingsChange"];
  log?: (line: string) => void;
}

/** How often a gateway that is on checks for Tailscale address changes, ms. */
const WATCH_MS = 10_000;

export const TAILSCALE_REQUIRED_ERROR =
  "Tailscale is required for Klein Remote. Install and sign in to Tailscale on this computer, then try again.";

/**
 * Hosts a @klein-kit/server inside the Electron main process strictly over
 * Tailscale (100.64.0.0/10) — no local Wi-Fi binding, no firewall hassles,
 * ultra-low latency WireGuard transport everywhere. Speaks TLS with a
 * self-signed certificate pinned by SHA-256 fingerprint, plus generates
 * short-lived Pair Codes (`XXXXX-XXXXX`) for effortless PC/Mac pairing.
 */
export class MobileGateway {
  #server: KleinServer | undefined;
  #starting: Promise<KleinServer> | undefined;
  /** Bumped by close(), so a start it let go of shuts itself down instead of coming up. */
  #generation = 0;
  /** The Tailscale address(es) #server listens on. */
  #addresses: HostAddress[] = [];
  /** On: keep it running, retry when Tailscale isn't up yet, and follow IP changes, until close(). */
  #keep = false;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #watch: ReturnType<typeof setInterval> | undefined;
  #refreshing: Promise<void> | undefined;
  readonly #backoff = new Backoff({ baseMs: 1_500, maxMs: 30_000 });
  #waiting: string | undefined;
  #phones = 0;
  #portMoved: { saved: number; port: number } | undefined;
  #unbound: string | undefined;
  readonly #options: MobileGatewayOptions;

  constructor(options: MobileGatewayOptions) {
    this.#options = options;
  }

  get running(): boolean {
    return this.#server !== undefined;
  }

  get machine() {
    return this.#server?.machine;
  }

  get starting(): boolean {
    return this.#starting !== undefined;
  }

  status(): MobileStatus {
    const server = this.#server;
    if (server === undefined) {
      return this.#waiting !== undefined ? { running: false, waiting: this.#waiting } : { running: false };
    }
    return {
      running: true,
      url: server.url,
      hosts: [...server.hosts],
      phones: this.#phones,
      ...(this.#portMoved !== undefined ? { portMoved: this.#portMoved } : {}),
    };
  }

  /** Start listening over Tailscale if needed and return the iOS QR payload + PC/Mac Pair Code. */
  async pairing(options: { refreshCode?: boolean } = {}): Promise<MobilePairing> {
    const server = await this.#ensure();
    const fingerprint = this.#fingerprint(server);
    const name = hostname().replace(/\.local$/i, "") || "Klein";
    const routes = this.#addresses.map((address): MobileRoute => {
      const url = new URL(server.url);
      url.hostname = address.address;
      // fp rides on the klein:// link itself, never inside `url`.
      const params = new URLSearchParams({ url: url.toString(), token: server.token, name });
      if (fingerprint !== undefined) params.set("fp", fingerprint);
      return {
        label: "Tailscale",
        url: url.toString(),
        payload: `klein://connect?${params.toString()}`,
      };
    });
    const tailscaleIp = this.#addresses.find((entry) => isTailscaleIpv4(entry.address))?.address;
    let pairCode = options.refreshCode === true ? undefined : server.pairCode;
    if (pairCode === undefined && tailscaleIp !== undefined) {
      pairCode = server.createPairCode(tailscaleIp);
    }
    return {
      token: server.token,
      ...(fingerprint !== undefined ? { fingerprint } : {}),
      routes,
      ...(pairCode !== undefined ? { pairCode } : {}),
      ...(tailscaleIp !== undefined ? { tailscaleIp } : {}),
    };
  }

  /** Generate a brand-new 10-minute PC/Mac Pair Code without revoking existing devices. */
  async refreshPairCode(): Promise<MobilePairing> {
    return this.pairing({ refreshCode: true });
  }

  /** Notify connected push-sync clients immediately that projects changed. */
  notifyProjectsChanged(): void {
    this.#server?.notifyProjectsChanged();
  }

  /** Notify connected push-sync clients immediately that sessions changed. */
  notifySessionsChanged(urgent = false): void {
    this.#server?.notifySessionsChanged(urgent);
  }

  /**
   * Swap in a freshly minted token. Connected devices are dropped by the
   * server (close 4401) and can only come back by pairing again.
   */
  rotateToken(token: string): void {
    this.#server?.setToken(token);
  }

  /**
   * Keep the server up while the user has Remote Access on: start it now,
   * retry with backoff if Tailscale isn't ready yet, and follow Tailscale IP
   * changes until close().
   */
  keepRunning(): void {
    if (this.#keep) return;
    this.#keep = true;
    this.#watch = setInterval(() => void this.refresh(), WATCH_MS);
    this.#watch.unref?.();
    void this.#attempt();
  }

  /** Check Tailscale interfaces now: start right away if Tailscale came up, or move if its IP changed. */
  refresh(): Promise<void> {
    if (!this.#keep) return Promise.resolve();
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    const server = this.#server;
    if (server === undefined) {
      if (this.#starting === undefined && this.#pick().length > 0) await this.#attempt();
      return;
    }
    const next = this.#pick();
    // If Tailscale briefly drops during sleep/wake, stay put until it comes back.
    if (next.length > 0 && !sameHosts(next, server.hosts)) await this.#move(server, next);
  }

  async #move(server: KleinServer, next: HostAddress[]): Promise<void> {
    const hosts = next;
    try {
      await server.setHosts(hosts.map((entry) => entry.address));
      this.#unbound = undefined;
    } catch (error) {
      const key = hosts.map((entry) => entry.address).join(", ");
      const quiet = this.#unbound === key;
      this.#unbound = key;
      if (!quiet) this.#options.log?.(`remote: could not move to ${key}: ${String(error)}`);
      return;
    }
    if (this.#server !== server || sameHosts(hosts, this.#addresses.map((entry) => entry.address))) return;
    this.#addresses = hosts;
    this.#options.onStatus?.(this.status());
  }

  async #attempt(): Promise<void> {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    try {
      await this.#ensure();
    } catch (error) {
      if (!this.#keep || this.#server !== undefined || this.#starting !== undefined) return;
      this.#waiting = error instanceof Error ? error.message : String(error);
      this.#options.onStatus?.(this.status());
      this.#retry = setTimeout(() => void this.#attempt(), this.#backoff.next());
      this.#retry.unref?.();
    }
  }

  #ensure(): Promise<KleinServer> {
    if (this.#server) return Promise.resolve(this.#server);
    if (this.#starting) return this.#starting;
    const generation = this.#generation;
    const starting: Promise<KleinServer> = this.#start()
      .then(async ({ server, addresses, portMoved }) => {
        if (generation !== this.#generation) {
          await server.close();
          throw new Error("The remote server was stopped.");
        }
        const token = this.#options.token();
        if (server.token !== token) server.setToken(token);
        this.#server = server;
        this.#addresses = addresses;
        this.#phones = 0;
        this.#portMoved = portMoved;
        this.#waiting = undefined;
        this.#backoff.reset();
        clearTimeout(this.#retry);
        this.#retry = undefined;
        this.#options.onStatus?.(this.status());
        return server;
      })
      .finally(() => {
        if (this.#starting === starting) this.#starting = undefined;
      });
    this.#starting = starting;
    return starting;
  }

  /**
   * Bind order: the port paired devices already know, then the default 12199,
   * then any free port. Strictly Tailscale interfaces only.
   */
  async #start(): Promise<{
    server: KleinServer;
    addresses: HostAddress[];
    portMoved: { saved: number; port: number } | undefined;
  }> {
    const addresses = this.#pick();
    if (addresses.length === 0) {
      throw new Error(TAILSCALE_REQUIRED_ERROR);
    }
    const permissionModes = this.#options.permissionModes?.();
    const options = {
      token: this.#options.token(),
      ...(this.#options.machine && { machine: this.#options.machine }),
      ...(this.#options.pairedComputer ? { pairedComputer: this.#options.pairedComputer } : {}),
      ...(this.#options.remoteControl ? { remoteControl: this.#options.remoteControl } : {}),
      suggestedProjects: this.#options.projects,
      ...(this.#options.sessionSource !== undefined ? { sessionSource: this.#options.sessionSource } : {}),
      ...(permissionModes !== undefined ? { permissionModes } : {}),
      tls: await this.#tls(),
      onClients: (count: number) => this.#clientsChanged(count),
      ...(this.#options.appearance !== undefined ? { appearance: this.#options.appearance } : {}),
      ...(this.#options.petSheet !== undefined ? { petSheet: this.#options.petSheet } : {}),
      ...(this.#options.media !== undefined ? { media: this.#options.media } : {}),
      linkedPage: portableDocument,
      ...(this.#options.settings !== undefined ? { settings: this.#options.settings } : {}),
      ...(this.#options.onSettingsChange !== undefined ? { onSettingsChange: this.#options.onSettingsChange } : {}),
      ...(this.#options.log !== undefined ? { log: this.#options.log } : {}),
    };
    const preferred = this.#options.preferredPort();
    const candidates = [
      ...(preferred !== undefined ? [preferred] : []),
      ...(preferred !== 12199 ? [12199] : []),
      0,
    ];
    let lastError: unknown;
    for (const port of candidates) {
      try {
        const server = await startServer({ ...options, host: addresses.map((entry) => entry.address), port });
        if (preferred === undefined) this.#options.rememberPort(server.port);
        const portMoved = preferred !== undefined && server.port !== preferred
          ? { saved: preferred, port: server.port }
          : undefined;
        return { server, addresses, portMoved };
      } catch (error) {
        lastError = error;
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    throw lastError;
  }

  /** Strictly Tailscale addresses only — never binds LAN/Wi-Fi or 0.0.0.0. */
  #pick(): HostAddress[] {
    const all = (this.#options.addresses ?? tailscaleAddresses)();
    const ts = all.filter((entry) => entry.kind === "tailscale");
    return ts.slice(0, 1);
  }

  #clientsChanged(count: number): void {
    if (this.#server === undefined) return;
    this.#phones = count;
    if (count > 0 && this.#portMoved !== undefined) {
      this.#options.rememberPort(this.#portMoved.port);
      this.#portMoved = undefined;
    }
    this.#options.onStatus?.(this.status());
  }

  async #tls(): Promise<TlsIdentity> {
    const saved = this.#options.loadTls();
    if (saved !== undefined && certificateUsable(saved.cert)) return saved;
    const tls = await createTlsIdentity();
    this.#options.saveTls(tls);
    return tls;
  }

  #fingerprint(server: KleinServer): string | undefined {
    return server.url.startsWith("wss:") ? server.certFingerprint : undefined;
  }

  async close(): Promise<void> {
    const wasWaiting = this.#waiting !== undefined;
    this.#keep = false;
    clearTimeout(this.#retry);
    clearInterval(this.#watch);
    this.#retry = undefined;
    this.#watch = undefined;
    this.#waiting = undefined;
    this.#backoff.reset();
    this.#generation += 1;
    const server = this.#server;
    const starting = this.#starting;
    this.#server = undefined;
    this.#starting = undefined;
    this.#addresses = [];
    this.#phones = 0;
    this.#portMoved = undefined;
    this.#unbound = undefined;
    await starting?.catch(() => undefined);
    await server?.close();
    if (server !== undefined || starting !== undefined || wasWaiting) this.#options.onStatus?.(this.status());
  }
}

function sameHosts(addresses: HostAddress[], hosts: readonly string[]): boolean {
  return addresses.map((entry) => entry.address).join() === hosts.join();
}
