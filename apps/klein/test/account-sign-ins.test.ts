import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountIdentity, ProviderId, ProviderStatus, StoredProviderAccount } from "@klein-kit/core";
import { AccountSignIns, type AccountEngine } from "../src/main/provider-accounts.js";
import type { AccountsUpdate } from "../src/shared/provider-accounts.js";

/** The engine's store in memory. `identities` is who each account's program says it is. */
function setup(provider: ProviderId, overrides: { status?: Partial<ProviderStatus>; version?: string } = {}) {
  const identities = new Map<string, AccountIdentity>([["default", { signedIn: true, email: "sam@example.com", plan: "one" }]]);
  const added: StoredProviderAccount[] = [];
  const own: StoredProviderAccount = { id: "default", provider, name: "Personal", enabled: true, env: {} };
  const engine: AccountEngine = {
    providerAccounts: async () => [own, ...added],
    addProviderAccount: async ({ enabled }) => {
      const account = { id: `added-${added.length + 1}`, provider, name: `Account ${added.length + 2}`, enabled, loginCommand: "login", env: { KLEIN_GEMINI_DIR: "/accounts/one" } };
      added.push(account);
      return account;
    },
    updateProviderAccount: async (id, change) => { Object.assign(added.find((account) => account.id === id)!, change); },
    removeProviderAccount: async (id) => { added.splice(added.findIndex((account) => account.id === id), 1); },
    accountIdentity: async (_provider, id) => identities.get(id) ?? { signedIn: false },
    describeProviderAccounts: async () => [own, ...added].map(({ env: _env, ...account }) => account),
    accountEnvironment: () => ({ ACCOUNT: "its own", ELECTRON_RUN_AS_NODE: "1" }),
  };
  const children: Array<ReturnType<typeof child>> = [];
  const child = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined });
  const spawn = vi.fn((..._args: any[]) => { const next = child(); children.push(next); return next; });
  const updates: AccountsUpdate[] = [];
  const service = new AccountSignIns({
    engine, platform: "linux", home: "/home/sample", spawn: spawn as never, emit: (update) => updates.push(update),
    detect: async () => ({ provider, installed: true, path: "/opt/agent", ...overrides.status }),
    version: async () => overrides.version ?? "grok 2.0.25 [unified]",
  });
  const started = (at = 0) => vi.waitFor(() => { if (!children[at]) throw new Error("Not started"); return children[at]!; });
  return { service, added, identities, spawn, updates, started };
}

afterEach(() => vi.useRealTimers());

describe("signing in to another account", () => {
  it("runs the sign-in in the account's own environment and turns it on once it is someone else", async () => {
    const { service, added, identities, spawn, updates, started } = setup("claude");
    const result = service.signIn("claude");
    const child = await started();
    expect(added[0]!.enabled).toBe(false);
    const [path, args, options] = spawn.mock.calls[0]!;
    expect([path, args]).toEqual(["/opt/agent", ["auth", "login"]]);
    expect(options.env).toMatchObject({ ACCOUNT: "its own" });
    expect(options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    child.stdout.write("Visit:\nhttps://claude.ai/oauth?state=sample\n");
    await vi.waitFor(() => expect(service.state).toMatchObject({ status: "browser", url: "https://claude.ai/oauth?state=sample" }));
    await expect(service.signIn("codex")).rejects.toThrow("already open");
    identities.set("added-1", { signedIn: true, email: "sam@studio.example" });
    child.emit("close", 0);
    expect(await result).toMatchObject({ id: "added-1", enabled: true });
    expect(updates.at(-1)).toEqual({ signIn: null, changed: true });
  });

  it("turns away the account Klein already has, but not another plan of the same address", async () => {
    const { service, added, identities, started } = setup("claude");
    const same = service.signIn("claude");
    identities.set("added-1", { signedIn: false });
    const first = await started();
    identities.set("added-1", { signedIn: true, email: "Sam@example.com", plan: "one" });
    first.emit("close", 0);
    await expect(same).rejects.toThrow("That is Personal, which Klein already has");
    expect(added).toEqual([]);

    identities.delete("added-1");
    const other = service.signIn("claude");
    const second = await started(1);
    identities.set("added-1", { signedIn: true, email: "sam@example.com", plan: "two" });
    second.emit("close", 0);
    expect(await other).toMatchObject({ enabled: true });
  });

  it("keeps an unfinished account off, and takes it over the next time", async () => {
    const { service, added, started } = setup("codex");
    const stopped = service.signIn("codex");
    const first = await started();
    service.stop();
    first.emit("close", null);
    expect(await stopped).toBeUndefined();
    const failed = service.signIn("codex");
    (await started(1)).emit("close", 0);
    await expect(failed).rejects.toThrow("didn't finish");
    expect(added).toHaveLength(1);
    expect(added[0]!.enabled).toBe(false);
  });

  it("signs in to Google by asking Antigravity, which opens the browser", async () => {
    const { service, identities, spawn, started } = setup("antigravity", { status: { version: "1.6.7" } });
    const result = service.signIn("antigravity");
    const child = await started();
    expect(spawn.mock.calls[0]![1]).toEqual(["acp", "--gemini-dir", "/accounts/one"]);
    const asked = () => String(child.stdin.read() ?? "");
    expect(JSON.parse(asked())).toMatchObject({ id: 1, method: "initialize" });
    child.stdout.write('{"jsonrpc":"2.0","id":1,"res');
    child.stdout.write('ult":{}}\n{"jsonrpc":"2.0","method":"note"}\n');
    expect(JSON.parse(await vi.waitFor(() => asked() || Promise.reject(new Error("Not asked"))))).toMatchObject({ id: 2, method: "authenticate", params: { methodId: "oauth-personal" } });
    identities.set("added-1", { signedIn: true, email: "sam@studio.example" });
    child.stdout.write('{"jsonrpc":"2.0","id":2,"result":{}}\n');
    expect(await result).toMatchObject({ enabled: true });
  });

  it("gives up on an account that reads the user's own sign-in", async () => {
    const { service, added, identities, spawn } = setup("claude");
    identities.set("added-1", { signedIn: true, email: "sam@example.com" });
    await expect(service.signIn("claude")).rejects.toThrow("keeps only one account");
    expect(spawn).not.toHaveBeenCalled();
    expect(added).toEqual([]);
  });

  it("doesn't start with a program that would sign the user out of their own account", async () => {
    const cursor = setup("cursor", { version: "2026.07.31" });
    await expect(cursor.service.signIn("cursor")).rejects.toThrow("keeps only one account");
    const google = setup("antigravity", { status: { version: "1.5.9" } });
    await expect(google.service.signIn("antigravity")).rejects.toThrow("keeps only one account");
    const missing = setup("claude", { status: { installed: false } });
    await expect(missing.service.signIn("claude")).rejects.toThrow("isn't installed");
    await expect(missing.service.signIn("opencode")).rejects.toThrow("can't sign in");
    for (const { spawn, added } of [cursor, google, missing]) { expect(spawn).not.toHaveBeenCalled(); expect(added).toEqual([]); }
  });
});
