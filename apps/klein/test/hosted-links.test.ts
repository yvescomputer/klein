// A klein:// link to a session an MCP client started on a real
// klein server, read the way main/main.ts does before it opens the chat:
// listed even once its agent stopped, and its conversation read back.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { memoryMcpStore, startServer } from "@klein-kit/server";
import type { KleinServer } from "@klein-kit/server";
import { installFakeProvider } from "../../../packages/server/test/fake-provider.js";
import { ConnectionRegistry } from "../src/main/connections.js";
import { historyTranscript } from "../src/main/deep-links.js";
import type { ServerRecord, WorkspaceStore } from "../src/main/store.js";

beforeAll(() => installFakeProvider());

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function mcpCall(server: KleinServer, key: string, name: string, args: Record<string, unknown>) {
  const response = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await response.json()) as { result: { content: Array<{ text: string }> } };
  return JSON.parse(body.result.content[0]!.text) as Record<string, unknown>;
}

describe("a link to an MCP client's session", () => {
  it("finds it after its agent stopped, and reads its conversation back", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "klein-link-")));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const server = await startServer({ port: 0, heartbeatMs: 0, mcp: memoryMcpStore(), idleSessionTimeoutMs: 60, retainClosedMs: 60 });
    cleanups.push(() => server.close());

    const record: ServerRecord = { id: "srv", label: "Attic", url: `ws://127.0.0.1:${server.port}/ws`, token: server.token, encrypted: false };
    const store = {
      servers: () => [record],
      serverToken: (entry: ServerRecord) => entry.token,
      setPendingCloses: () => undefined,
    } as unknown as WorkspaceStore;
    const registry = new ConnectionRegistry(store, "This computer", () => undefined);
    cleanups.push(() => registry.disposeAll());
    const connection = registry.require("srv");

    // The MCP client starts a session with the server's MCP endpoint.
    const admin = await import("@klein-kit/client").then(({ connect }) => connect(record.url, { token: server.token, pingIntervalMs: 0 }));
    cleanups.push(() => admin.close());
    await admin.request("mcp.configure", { enabled: true });
    const { secret } = await admin.request("mcp.keys.create", { name: "laptop", maxMode: "full-auto" });
    const started = await mcpCall(server, secret, "start_session", { agent: "pi", cwd: dir, prompt: "Fix the login bug", permission_mode: "full-auto" });
    const id = started["session_id"] as string;
    await new Promise((resolve) => setTimeout(resolve, 250)); // Idle-closed, then retired.

    const listed = (await connection.listSessions()).find((info) => info.sessionId === id);
    expect(listed).toMatchObject({ status: "ended", resumable: true, cwd: dir, provider: "pi", permissionMode: "full-auto" });

    const history = await connection.sessionHistory(id);
    expect(historyTranscript(history)).toEqual([
      { role: "user", text: "Fix the login bug", turnId: expect.any(String) },
      { role: "assistant", text: "echo: Fix the login bug", turnId: expect.any(String) },
    ]);

    // The chat then attaches for real, after what it read, and can go on.
    const session = await connection.attach(id, history.seq);
    expect(session.id).toBe(id);
    const result = await session.prompt("Now add a test");
    expect(result.text).toBe("echo: Now add a test");
  });
});
