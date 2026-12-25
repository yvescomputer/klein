import { createServer as createNetServer } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { connect } from "@klein-kit/client";
import type { KleinClient, WebSocketInit, WebSocketLike } from "@klein-kit/client";
import { tailscaleAddresses } from "@klein-kit/server";
import type { HostAddress } from "@klein-kit/server";
import { MobileGateway } from "../src/main/mobile.js";
import type { MobileGatewayOptions } from "../src/main/mobile.js";
import { certFingerprint } from "../src/main/tls-identity.js";
import type { TlsIdentity } from "../src/main/tls-identity.js";
import type { MobileStatus } from "../src/shared/ipc.js";

const hasTailscale = tailscaleAddresses().length > 0;

const factory = (url: string, init: WebSocketInit): WebSocketLike =>
  new WebSocket(url, init.protocols, init as WebSocket.ClientOptions) as unknown as WebSocketLike;

let gateway: MobileGateway | undefined;
let client: KleinClient | undefined;

afterEach(async () => {
  await client?.close();
  await gateway?.close();
  client = undefined;
  gateway = undefined;
});

describe.skipIf(!hasTailscale)("MobileGateway (live Tailscale)", () => {
  it("serves wss:// on Tailscale only and pairs with the pinned fingerprint and pair code", async () => {
    let token = "first-token-0123456789";
    let saved: TlsIdentity | undefined;
    const statuses: MobileStatus[] = [];
    gateway = new MobileGateway({
      token: () => token,
      projects: () => [],
      preferredPort: () => undefined,
      rememberPort: () => undefined,
      loadTls: () => saved,
      saveTls: (tls) => {
        saved = tls;
      },
      onStatus: (status) => statuses.push(status),
    });
    expect(gateway.status()).toEqual({ running: false });

    const pairing = await gateway.pairing();
    expect(pairing.routes).toHaveLength(1);
    expect(pairing.routes[0]!.label).toBe("Tailscale");
    expect(pairing.pairCode?.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-/);
    const link = new URL(pairing.routes[0]!.payload);
    expect(link.protocol).toBe("klein:");
    expect(link.host).toBe("connect");
    const url = link.searchParams.get("url")!;
    expect(url).toMatch(/^wss:\/\/100\.\d+\.\d+\.\d+:\d+\/ws$/);
    expect(link.searchParams.get("token")).toBe(token);
    expect(link.searchParams.get("fp")).toBe(certFingerprint(saved!.cert));

    client = await connect(url, { token, fingerprint: pairing.fingerprint!, webSocket: factory });
    expect(client.state).toBe("connected");
  }, 30_000);
});

const tsMock = (address = "127.0.0.1"): HostAddress => ({
  address,
  kind: "tailscale",
  interface: "tailscale0",
  cidr: `${address}/32`,
});

const lanMock = (address = "192.168.1.20"): HostAddress => ({
  address,
  kind: "lan",
  interface: "en0",
  cidr: `${address}/24`,
});

function testGateway(overrides: Partial<MobileGatewayOptions> = {}): { statuses: MobileStatus[] } {
  let saved: TlsIdentity | undefined;
  const statuses: MobileStatus[] = [];
  gateway = new MobileGateway({
    token: () => "test-token-0123456789",
    projects: () => [],
    preferredPort: () => undefined,
    rememberPort: () => undefined,
    loadTls: () => saved,
    saveTls: (tls) => {
      saved = tls;
    },
    onStatus: (status) => statuses.push(status),
    addresses: () => [tsMock()],
    ...overrides,
  });
  return { statuses };
}

describe("MobileGateway Tailscale-only enforcement", () => {
  it("ignores LAN Wi-Fi addresses and waits until Tailscale is available", async () => {
    let addresses: HostAddress[] = [lanMock("192.168.1.20")];
    testGateway({ addresses: () => addresses });
    gateway!.keepRunning();
    await expect.poll(() => gateway!.status().waiting).toMatch(/Tailscale is required/);
    expect(gateway!.running).toBe(false);

    addresses = [lanMock("192.168.1.20"), tsMock("127.0.0.1")];
    await gateway!.refresh();
    expect(gateway!.status()).toMatchObject({
      running: true,
      url: expect.stringMatching(/^wss:\/\/127\.0\.0\.1:\d+\/ws$/),
      hosts: ["127.0.0.1"],
    });
    expect(gateway!.status().waiting).toBeUndefined();
    const pairing = await gateway!.pairing();
    expect(pairing.routes.map((r) => r.label)).toEqual(["Tailscale"]);
  }, 30_000);

  it("keeps retrying by itself after Tailscale comes up", async () => {
    let addresses: HostAddress[] = [];
    testGateway({ addresses: () => addresses });
    gateway!.keepRunning();
    await expect.poll(() => gateway!.status().waiting).toMatch(/Tailscale/);
    addresses = [tsMock()];
    await expect.poll(() => gateway!.running, { timeout: 8000 }).toBe(true);
  }, 30_000);

  it("stays off once closed, even mid-start", async () => {
    const { statuses } = testGateway();
    gateway!.keepRunning();
    await gateway!.close();
    expect(gateway!.running).toBe(false);
    await gateway!.refresh();
    expect(gateway!.running).toBe(false);
    expect(statuses.at(-1)).toEqual({ running: false });
  }, 30_000);

  it.skipIf(process.platform === "darwin")("follows a new Tailscale address on the same port", async () => {
    let addresses = [tsMock("127.0.0.1")];
    const { statuses } = testGateway({ addresses: () => addresses });
    gateway!.keepRunning();
    await expect.poll(() => gateway!.running).toBe(true);
    const before = gateway!.status().url!;
    const port = new URL(before).port;

    addresses = [tsMock("127.0.0.2")];
    await gateway!.refresh();
    expect(gateway!.status().url).toBe(`wss://127.0.0.2:${port}/ws`);
    expect(statuses.at(-1)?.url).toBe(`wss://127.0.0.2:${port}/ws`);
    const pairing = await gateway!.pairing();
    expect(pairing.routes.map((route) => route.url)).toEqual([`wss://127.0.0.2:${port}/ws`]);
  }, 30_000);

  it("comes up on a token revoked while it was starting", async () => {
    let token = "first-token-0123456789";
    testGateway({ token: () => token });
    const pending = gateway!.pairing();
    expect(gateway!.starting).toBe(true);
    token = "second-token-0123456789";
    expect((await pending).token).toBe(token);
  }, 30_000);

  it("lets go of a start that close() stops, so a pairing right after starts afresh", async () => {
    testGateway();
    const doomed = gateway!.pairing();
    const closing = gateway!.close();
    const fresh = gateway!.pairing();
    await expect(doomed).rejects.toThrow(/stopped/);
    await closing;
    await fresh;
    expect(gateway!.running).toBe(true);
  }, 30_000);

  it("tracks connected devices and revokes cleanly", async () => {
    let token = "first-token-0123456789";
    const { statuses } = testGateway({ token: () => token });
    const pairing = await gateway!.pairing();
    expect(gateway!.status().phones).toBe(0);

    client = await connect(pairing.routes[0]!.url, {
      token: pairing.token,
      fingerprint: pairing.fingerprint!,
      webSocket: factory,
    });
    await expect.poll(() => gateway!.status().phones).toBe(1);
    expect(statuses.some((status) => status.phones === 1)).toBe(true);

    const states: string[] = [];
    client.onStateChange((state) => states.push(state));
    token = "second-token-0123456789";
    gateway!.rotateToken(token);
    await expect
      .poll(() => states.includes("blocked") || states.includes("reconnecting"), { timeout: 5000 })
      .toBe(true);
    await client.close();
    client = undefined;
    await expect.poll(() => gateway!.status().phones).toBe(0);
  }, 30_000);
});

describe("MobileGateway ports", () => {
  it("keeps the saved port when it's taken, and adopts the fallback once a device uses it", async () => {
    const blocker = createNetServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const taken = (blocker.address() as AddressInfo).port;
    const remembered: number[] = [];
    try {
      testGateway({ preferredPort: () => taken, rememberPort: (port) => remembered.push(port) });
      const pairing = await gateway!.pairing();
      const status = gateway!.status();
      expect(status.portMoved?.saved).toBe(taken);
      expect(status.portMoved?.port).not.toBe(taken);
      expect(remembered).toEqual([]);

      client = await connect(pairing.routes[0]!.url, {
        token: pairing.token,
        fingerprint: pairing.fingerprint!,
        webSocket: factory,
      });
      await expect.poll(() => remembered).toEqual([status.portMoved!.port]);
      expect(gateway!.status().portMoved).toBeUndefined();
    } finally {
      blocker.close();
    }
  }, 30_000);

  it("remembers the first port it ever binds", async () => {
    const remembered: number[] = [];
    testGateway({ rememberPort: (port) => remembered.push(port) });
    await gateway!.pairing();
    expect(remembered).toEqual([new URL(gateway!.status().url!).port].map(Number));
    expect(gateway!.status().portMoved).toBeUndefined();
  }, 30_000);
});
