import { RemoteError } from "@klein-kit/client";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { checkServer, ConnectionRegistry, migrateSavedUrl, reattachFailure, SERVER_REMOVED } from "../src/main/connections.js";
import type { ServerRecord, WorkspaceStore } from "../src/main/store.js";
import type { ConnectionInfo } from "../src/shared/ipc.js";

/**
 * A stand-in klein server that accepts sockets and says hello only when the
 * test tells it to, so a connect can be caught half way.
 */
async function silentServer(results: Record<string, unknown> = {}) {
  const wss = new WebSocketServer({ port: 0, handleProtocols: () => "klein-remote.v1" });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  const sockets: WebSocket[] = [];
  const pings: number[] = [];
  const ops: Array<{ op: string; params: unknown }> = [];
  wss.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data)) as { t: string; id: number; op: string; params: unknown };
      if (frame.t !== "req") return;
      ops.push({ op: frame.op, params: frame.params });
      if (frame.op === "ping") pings.push(frame.id);
      socket.send(JSON.stringify({ t: "res", id: frame.id, ok: true, result: results[frame.op] ?? {} }));
    });
  });
  const port = (wss.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/ws`,
    sockets,
    pings,
    ops,
    hello: (socket: WebSocket, extra: Record<string, unknown> = {}) =>
      socket.send(JSON.stringify({ t: "hello", protocol: 1, version: "test", ...extra })),
    close: () => new Promise<void>((resolve) => wss.close(() => resolve())),
  };
}

const servers: Array<{ close: () => Promise<void> }> = [];
const registries: ConnectionRegistry[] = [];
afterEach(async () => {
  for (const registry of registries.splice(0)) await registry.disposeAll();
  for (const server of servers.splice(0)) await server.close();
});

function registryFor(
  url: string,
  statuses: ConnectionInfo[] = [],
  saved: Partial<ServerRecord> = {},
): ConnectionRegistry {
  const record: ServerRecord = { id: "srv", label: "Box", url, token: "t", encrypted: false, ...saved };
  const records = [record];
  const store = {
    servers: () => records,
    serverToken: (entry: ServerRecord) => entry.token,
    addServer: (input: { label: string; url: string; token: string; fingerprint?: string }) => {
      const added: ServerRecord = { id: `srv-${records.length + 1}`, encrypted: false, ...input };
      records.push(added);
      return added;
    },
    updateServer: (id: string, patch: { label: string; url: string; token?: string; fingerprint?: string }) => {
      const found = records.find((entry) => entry.id === id);
      if (!found) return undefined;
      Object.assign(found, { label: patch.label || patch.url, url: patch.url }, patch.token ? { token: patch.token } : {});
      if (patch.fingerprint !== undefined) found.fingerprint = patch.fingerprint;
      else delete found.fingerprint;
      return { ...found };
    },
    removeServer: (id: string) => records.splice(records.findIndex((entry) => entry.id === id), 1),
    setPendingCloses: (_id: string, sessionIds: string[]) => {
      record.pendingCloses = sessionIds;
      saved.pendingCloses = sessionIds;
    },
  } as unknown as WorkspaceStore;
  const registry = new ConnectionRegistry(store, "This computer", (info) => statuses.push(info));
  registries.push(registry);
  return registry;
}

const until = async (check: () => boolean, ms = 2_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("RemoteConnection", () => {
  it("reads a hosted session's conversation without staying attached to it", async () => {
    const snapshot = {
      sessionId: "s1",
      provider: "codex",
      nativeSessionId: "native-1",
      model: "gpt-6.1",
      seq: 17,
      activeTurnId: "t3",
      activeTurnInput: "Add a test",
      activeTurnSteers: [{ turnId: "t3b", input: "Cover edge cases too" }],
      settledTurns: [
        {
          turnId: "t1",
          input: "Fix it",
          steered: [{ turnId: "t1b", input: "And keep it short" }],
          outcome: "completed",
          result: { turnId: "t1", text: "Fixed.", filesChanged: [] },
        },
        { turnId: "t2", input: "Again", outcome: "failed", error: { message: "rate limited" } },
      ],
    };
    const sessions = [{ sessionId: "s1", provider: "codex", status: "live", createdAt: 1, lastSeq: 17, cwd: "/srv/app" }];
    const server = await silentServer({ "session.attach": { snapshot, replay: "snapshot" }, "session.list": { sessions } });
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!);
    const connection = registry.require("srv");
    expect(await connection.listSessions()).toEqual(sessions);
    expect(await connection.sessionHistory("s1")).toEqual({
      seq: 17,
      nativeSessionId: "native-1",
      model: "gpt-6.1",
      turns: [
        { turnId: "t1", input: "Fix it", steered: [{ turnId: "t1b", input: "And keep it short" }], reply: "Fixed." },
        { turnId: "t2", input: "Again", error: "rate limited" },
      ],
      activeTurnId: "t3",
      activeInput: "Add a test",
      activeSteers: [{ turnId: "t3b", input: "Cover edge cases too" }],
    });
    await until(() => server.ops.some((entry) => entry.op === "session.detach"));
    expect(server.ops.filter((entry) => entry.op.startsWith("session.")).map((entry) => entry.op))
      .toEqual(["session.list", "session.attach", "session.detach"]);
  });

  it("probes saved servers at launch, so a healthy one doesn't read as not connected", async () => {
    const server = await silentServer();
    servers.push(server);
    const statuses: ConnectionInfo[] = [];
    registryFor(server.url, statuses);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!);
    await until(() => statuses.at(-1)?.status === "connected");
  });

  it("drops a connect that finishes after the server was removed", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    await registry.remove("srv");
    const socket = server.sockets[0]!;
    server.hello(socket);
    await until(() => socket.readyState === socket.CLOSED);
  });

  it("keeps one client when Reconnect is pressed while connecting", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    const first = registry.reconnect("srv");
    const second = registry.reconnect("srv");
    for (const socket of server.sockets) server.hello(socket);
    await Promise.all([first, second]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const open = server.sockets.filter((socket) => socket.readyState === socket.OPEN);
    expect(open).toHaveLength(1);
  });

  it("checks a healthy link on Reconnect instead of cutting its chats", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!);
    await until(() => registry.list().find((entry) => entry.id === "srv")?.status === "connected");
    await registry.reconnect("srv");
    await until(() => server.pings.length === 1);
    expect(server.sockets).toHaveLength(1);
    expect(server.sockets[0]!.readyState).toBe(server.sockets[0]!.OPEN);
  });

  it("lets a server that was only probed go when its link drops, instead of retrying forever", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!);
    await until(() => registry.list().find((entry) => entry.id === "srv")?.status === "connected");
    server.sockets[0]!.terminate();
    await until(() => registry.list().find((entry) => entry.id === "srv")?.status === "closed");
    expect(registry.list().find((entry) => entry.id === "srv")?.error).toMatch(/reconnects when you use it/);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.sockets).toHaveLength(1);
  });

  it("sends a close saved while the server was down once it is reachable", async () => {
    const server = await silentServer();
    servers.push(server);
    const saved: Partial<ServerRecord> = { pendingCloses: ["gone"] };
    registryFor(server.url, [], saved);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!);
    await until(() => server.ops.some((entry) => entry.op === "session.close"));
    expect(server.ops.find((entry) => entry.op === "session.close")?.params).toEqual({ sessionId: "gone" });
    await until(() => saved.pendingCloses === undefined || saved.pendingCloses.length === 0);
  });

  it("keeps a close made while the server is unreachable", async () => {
    const server = await silentServer();
    const url = server.url;
    await server.close(); // Nothing listens there now.
    const saved: Partial<ServerRecord> = {};
    const registry = registryFor(url, [], saved);
    await registry.get("srv").closeHosted("lost-one");
    expect(registry.list().find((entry) => entry.id === "srv")?.status).toBe("closed");
    expect(saved.pendingCloses).toEqual(["lost-one"]);
  });

  it("reports maxUploadBytes from hello and uploads files to the remote server", async () => {
    const server = await silentServer({ upload: { path: "/tmp/klein-uploads-abc/12345678-shot.png" } });
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!, { maxUploadBytes: 1024 });
    await until(() => registry.list().find((entry) => entry.id === "srv")?.maxUploadBytes === 1024);

    const connection = registry.require("srv");
    const remotePath = await connection.upload("shot.png", Buffer.from("pixels"));
    expect(remotePath).toBe("/tmp/klein-uploads-abc/12345678-shot.png");
    expect(server.ops.find((entry) => entry.op === "upload")?.params).toEqual({
      name: "shot.png",
      data: Buffer.from("pixels").toString("base64"),
    });
    await expect(connection.upload("too-big.bin", Buffer.alloc(1025))).rejects.toThrow(/exceeds/);
  });
});

describe("server records", () => {
  it("edits a server in place, keeping its id, and dials the new address", async () => {
    const first = await silentServer();
    const second = await silentServer();
    servers.push(first, second);
    const registry = registryFor(first.url);
    await until(() => first.sockets.length === 1);
    first.hello(first.sockets[0]!);
    await until(() => registry.list().find((entry) => entry.id === "srv")?.status === "connected");
    const info = await registry.update({ id: "srv", label: "Moved", url: second.url, token: "new" });
    expect(info).toMatchObject({ id: "srv", label: "Moved", url: second.url });
    await until(() => second.sockets.length === 1);
    second.hello(second.sockets[0]!);
    await until(() => registry.list().find((entry) => entry.id === "srv")?.status === "connected");
    await until(() => first.sockets[0]!.readyState === first.sockets[0]!.CLOSED);
  });

  it("refuses a second entry for an address that's already saved", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    expect(() => registry.add({ label: "", url: server.url.replace("/ws", ""), token: "t" })).toThrow(/already added/);
    expect(() => registry.add({ label: "", url: "ws://127.0.0.1:1", token: " " })).toThrow(/token/);
  });

  it("never runs a removed server's chats on this computer", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await registry.remove("srv");
    const removed = registry.get("srv");
    expect(removed.info).toMatchObject({ id: "srv", kind: "remote" });
    expect(removed.available).toBe(false);
    await expect(removed.resumeSession({ provider: "claude", sessionId: "x" })).rejects.toThrow(SERVER_REMOVED);
    await expect(removed.createAgent({ provider: "claude" })).rejects.toThrow(SERVER_REMOVED);
  });

  it("asks a server for its accounts, and one too old to have them for nothing", async () => {
    const server = await silentServer({
      "accounts.list": { switching: "manual", accounts: [{ id: "default", name: "Studio", preferred: true }, { id: "w", name: "Work" }] },
    });
    servers.push(server);
    const connection = registryFor(server.url).require("srv");
    const connecting = connection.detect().catch(() => undefined);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!, { capabilities: ["accounts"] });
    await connecting;
    expect(await connection.accounts!("claude")).toEqual({ switching: "manual", accounts: [
      { id: "default", name: "Studio", preferred: true, provider: "claude", enabled: true }, { id: "w", name: "Work", provider: "claude", enabled: true },
    ] });
    await connection.preferAccount!("claude", "w");
    expect(server.ops.slice(-2)).toEqual([
      { op: "accounts.list", params: { provider: "claude" } }, { op: "accounts.prefer", params: { provider: "claude", account: "w" } },
    ]);

    const old = await silentServer();
    servers.push(old);
    const before = registryFor(old.url).require("srv");
    const dialing = before.detect().catch(() => undefined);
    await until(() => old.sockets.length === 1);
    old.hello(old.sockets[0]!);
    await dialing;
    expect(await before.accounts!("claude")).toBeUndefined();
    await expect(before.preferAccount!("claude", "w")).rejects.toThrow("older version");
  });

  it("reports the modes a server allows", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!, { permissionModes: ["ask", "accept-edits"] });
    await until(() => registry.list().find((entry) => entry.id === "srv")?.status === "connected");
    expect(registry.list().find((entry) => entry.id === "srv")?.permissionModes).toEqual(["ask", "accept-edits"]);
  });

  it("takes a restarted server's new modes when the link comes back", async () => {
    const server = await silentServer();
    servers.push(server);
    const registry = registryFor(server.url);
    await until(() => server.sockets.length === 1);
    server.hello(server.sockets[0]!, { permissionModes: ["ask"] });
    await registry.get("srv").permissionModes(); // In use, so the client reconnects by itself.
    server.sockets[0]!.terminate();
    await until(() => server.sockets.length === 2, 5_000);
    server.hello(server.sockets[1]!, { permissionModes: ["accept-edits", "full-auto"] });
    await until(() =>
      registry.list().find((entry) => entry.id === "srv")?.permissionModes?.includes("full-auto") === true,
    );
  });

  it("relabels an unnamed server with its migrated address", () => {
    const registry = registryFor("ws://127.0.0.1:1", [], { label: "ws://127.0.0.1:1" });
    expect(registry.list().find((entry) => entry.id === "srv")).toMatchObject({
      label: "ws://127.0.0.1:1/ws",
      url: "ws://127.0.0.1:1/ws",
    });
  });
});

describe("checkServer", () => {
  const saved: ServerRecord[] = [
    { id: "a", label: "Box", url: "wss://100.91.1.5:12199/ws", token: "t", encrypted: false },
  ];

  it("normalizes Tailscale addresses and labels by it when unnamed", () => {
    expect(checkServer({ label: " ", url: "100.91.1.2" }, [])).toEqual({
      label: "wss://100.91.1.2:12199/ws",
      url: "wss://100.91.1.2:12199/ws",
    });
  });

  it("applies a pin to wss:// and https:// in any case on Tailscale hosts, and normalizes it", () => {
    const pin = "AB:".repeat(31) + "AB";
    expect(checkServer({ label: "x", url: "HTTPS://box.tail1234.ts.net:12199", fingerprint: pin }, []).fingerprint).toBe("ab".repeat(32));
    expect(() => checkServer({ label: "x", url: "ws://box.tail1234.ts.net:12199", fingerprint: pin }, [])).toThrow(/wss/);
    expect(() => checkServer({ label: "x", url: "wss://box.tail1234.ts.net:12199", fingerprint: "abc" }, [])).toThrow(/64 hex/);
  });

  it("rejects non-Tailscale LAN addresses, malformed addresses, and duplicates", () => {
    expect(() => checkServer({ label: "", url: "wss://192.168.1.20:12199" }, [])).toThrow(/requires Tailscale/);
    expect(() => checkServer({ label: "", url: "wss://10.0.0.5:12199" }, [])).toThrow(/requires Tailscale/);
    expect(() => checkServer({ label: "", url: "wss//host" }, [])).toThrow(/isn't a server address/);
    expect(() => checkServer({ label: "", url: "WSS://100.91.1.5" }, saved)).toThrow(/already added, as Box/);
  });
});

describe("migrateSavedUrl", () => {
  it("keeps the port an old portless address dialed, and normalizes the rest", () => {
    expect(migrateSavedUrl("wss://klein.example.com")).toBe("wss://klein.example.com:443/ws");
    expect(migrateSavedUrl("ws://127.0.0.1:12199")).toBe("ws://127.0.0.1:12199/ws");
    expect(migrateSavedUrl("100.91.1.2")).toBe("ws://100.91.1.2:80/ws");
    expect(migrateSavedUrl("wss://10.0.0.5:12199/ws")).toBe("wss://10.0.0.5:12199/ws");
  });
});

describe("reattachFailure", () => {
  it("says the server forgot the session instead of quoting its id", () => {
    const error = new RemoteError("NOT_FOUND", 'unknown session "c1e289c3"');
    expect(reattachFailure(error)).toBe("The server no longer has this session.");
  });

  it("passes any other failure through", () => {
    expect(reattachFailure(new RemoteError("CONNECTION_LOST", "socket closed"))).toBe("socket closed");
    expect(reattachFailure("boom")).toBe("boom");
  });
});
