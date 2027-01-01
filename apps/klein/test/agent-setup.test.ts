import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ProviderStatus } from "@klein-kit/core";
import { AgentSetup, setupSpawn, signInUrl, type AgentSetupOptions } from "../src/main/agent-setup.js";
import { ACCOUNT_ORDER, AGENT_SETUP, installCommand, setupCommand, type AgentSetupState } from "../src/shared/agent-setup.js";

const CODEX: ProviderStatus = { provider: "codex", installed: true, path: "/opt/agents/codex", authenticated: false };

/** A command that does nothing until the test says so. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined,
  });
  return child;
}

function setup(overrides: Partial<AgentSetupOptions> = {}, found: ProviderStatus[] = [CODEX]) {
  const states: AgentSetupState[] = [];
  const children: ReturnType<typeof fakeChild>[] = [];
  const spawn = vi.fn((..._args: any[]) => {
    const child = fakeChild();
    children.push(child);
    return child;
  });
  const options = {
    platform: "linux" as NodeJS.Platform, env: { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" } as NodeJS.ProcessEnv, home: "/home/sample",
    detect: vi.fn(async () => found), emit: (state: AgentSetupState) => states.push(state), spawn: spawn as never, ...overrides,
  };
  const service = new AgentSetup(options);
  return { service, options, spawn, children, states, last: () => states.at(-1)! };
}

afterEach(() => vi.useRealTimers());

describe("the commands", () => {
  it("knows an install for every account and signs in only where the browser does it", () => {
    for (const provider of ACCOUNT_ORDER) {
      expect(installCommand(provider, "linux")).not.toBe("");
      expect(setupCommand("signIn", { provider }, "linux") !== undefined).toBe(["codex", "claude", "cursor"].includes(provider));
    }
    expect(ACCOUNT_ORDER.slice(0, 3)).toEqual(["codex", "claude", "cursor"]);
    expect(installCommand("claude", "win32")).toBe("irm https://claude.ai/install.ps1 | iex");
    expect(installCommand("pi", "win32")).toBe(installCommand("pi", "linux"));
  });

  it("uses the name Cursor's program has here", () => {
    expect(setupCommand("signIn", { provider: "cursor", path: "/usr/bin/cursor-agent" }, "linux")).toBe("cursor-agent login");
    expect(setupCommand("signIn", { provider: "cursor", path: "C:\\Cursor\\cursor-agent.cmd" }, "win32")).toBe("cursor-agent login");
    expect(setupCommand("signIn", { provider: "cursor", path: "/home/sample/.local/bin/agent" }, "linux")).toBe("agent login");
  });

  it("signs in to Google itself once Antigravity can open the browser", () => {
    expect(setupCommand("signIn", { provider: "antigravity", version: "1.6.7" }, "linux")).toBe("agy login");
    expect(setupCommand("signIn", { provider: "antigravity", version: "2.0.0" }, "linux")).toBe("agy login");
    expect(setupCommand("signIn", { provider: "antigravity", version: "1.5.12" }, "linux")).toBeUndefined();
  });

  it("hands the shell the command untouched", () => {
    const command = installCommand("codex", "linux");
    expect(setupSpawn(command, "linux")).toEqual({ file: "/bin/sh", args: ["-c", command] });
    expect(setupSpawn("codex login", "win32").args.at(-1)).toBe("codex login");
  });
});

describe("signInUrl", () => {
  const hosts = AGENT_SETUP.codex.signInHosts!;
  it("offers only a whole address on the provider's own site", () => {
    expect(signInUrl("Visit\nhttps://auth.openai.com/authorize?state=sample\n", hosts)).toBe("https://auth.openai.com/authorize?state=sample");
    expect(signInUrl("Visit https://auth.openai.com/authorize?sta", hosts)).toBeUndefined();
    for (const link of [
      "http://auth.openai.com/", "https://openai.com.example.test/", "https://notopenai.com/",
      "https://openai.com@example.test/", "https://user:pw@openai.com/", "https://openai.com:8443/",
    ]) expect(signInUrl(`${link}\n`, hosts), link).toBeUndefined();
  });
});

describe("AgentSetup", () => {
  it("runs nothing but the command that was confirmed", async () => {
    const { service, spawn } = setup();
    await expect(service.start({ provider: "codex", action: "signIn", command: "codex login; echo sample" })).rejects.toThrow("changed");
    await expect(service.start({ provider: "pi", action: "signIn", command: "pi" })).rejects.toThrow("isn't installed");
    await expect(service.start({ provider: "toString" as never, action: "install", command: "x" })).rejects.toThrow("doesn't know");
    await expect(service.start({ provider: "codex", action: "run" as never, command: "codex login" })).rejects.toThrow("doesn't know");
    expect(spawn).not.toHaveBeenCalled();
    // A refusal leaves the way clear.
    await service.start({ provider: "codex", action: "signIn", command: "codex login" });
    expect(spawn).toHaveBeenCalledOnce();
    await expect(service.start({ provider: "codex", action: "signIn", command: "codex login" })).rejects.toThrow("still running");
  });

  it("leaves terminal sign-ins to a terminal", async () => {
    const { service, spawn } = setup({}, [{ provider: "opencode", installed: true, authenticated: false }]);
    await expect(service.start({ provider: "opencode", action: "signIn", command: "opencode auth login" })).rejects.toThrow("changed");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("offers the sign-in page, sends the command nothing, and is done once Klein sees the account", async () => {
    vi.useFakeTimers();
    let found = [CODEX];
    const { service, spawn, children, last } = setup({ detect: async () => found });
    await service.start({ provider: "codex", action: "signIn", command: "codex login" });
    const { env, cwd, stdio } = spawn.mock.calls[0]![2];
    expect(cwd).toBe("/home/sample");
    expect(stdio).toEqual(["pipe", "pipe", "pipe"]);
    expect(env.PATH).toBe(["/opt/agents", "/usr/bin"].join(delimiter));
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    children[0]!.stderr.write("Open this page:\nhttps://auth.openai.com/authorize?state=sample\n");
    await vi.advanceTimersByTimeAsync(200);
    expect(last()).toMatchObject({ status: "running", url: "https://auth.openai.com/authorize?state=sample" });
    expect(children[0]!.stdin.read()).toBeNull();
    found = [{ ...CODEX, authenticated: true }];
    children[0]!.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toMatchObject({ status: "done", output: "" });
    expect(last().url).toBeUndefined();
  });

  it("doesn't take a clean exit for success", async () => {
    vi.useFakeTimers();
    const signedOut = setup();
    await signedOut.service.start({ provider: "codex", action: "signIn", command: "codex login" });
    signedOut.children[0]!.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(signedOut.last()).toMatchObject({ status: "failed", error: "Sign-in didn't finish." });

    const missing = setup({}, [{ provider: "claude", installed: false }]);
    await missing.service.start({ provider: "claude", action: "install", command: installCommand("claude", "linux") });
    expect(missing.spawn.mock.calls[0]![2].stdio[0]).toBe("ignore");
    missing.children[0]!.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(missing.last().error).toContain("can't find Claude Code");

    // Offline, `curl … | bash` still ends well: bash had nothing to run.
    await missing.service.start({ provider: "claude", action: "install", command: installCommand("claude", "linux") });
    missing.children[1]!.stderr.write("curl: (6) Could not resolve host: claude.ai\n");
    await vi.advanceTimersByTimeAsync(200);
    missing.children[1]!.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(missing.last().error).toContain("Check your connection");
  });

  it("says when Node.js is what's missing, and can try again", async () => {
    const { service, children, last } = setup({}, []);
    const request = { provider: "pi", action: "install", command: installCommand("pi", "linux") } as const;
    await service.start(request);
    children[0]!.emit("close", 127);
    expect(last()).toMatchObject({ status: "failed", error: expect.stringContaining("Node.js") });
    await service.start(request);
    expect(last()).toMatchObject({ status: "running", output: "" });
    expect(last().error).toBeUndefined();
  });

  it("asks Claude Code itself, and takes no answer for one", async () => {
    const found: ProviderStatus[] = [{ provider: "claude", installed: true, path: "/opt/agents/claude" }];
    const answer = vi.fn(async () => '{"loggedIn":false}');
    const { service } = setup({ claudeStatus: answer }, found);
    expect(await service.signedIn("claude")).toBe(false);
    answer.mockResolvedValueOnce('{"loggedIn":true}');
    expect(await service.signedIn("claude")).toBe(true);
    answer.mockResolvedValueOnce("unknown command");
    expect(await service.signedIn("claude")).toBeUndefined();
    expect(await service.signedIn("codex")).toBeUndefined();
  });

  it("finds what a Windows installer just put on the user's PATH", async () => {
    vi.useFakeTimers();
    const env: NodeJS.ProcessEnv = { PATH: "C:\\Windows" };
    const { service, children, last } = setup({ platform: "win32", env, userPath: async () => "C:\\Windows;C:\\Codex\\bin" }, []);
    await service.start({ provider: "codex", action: "install", command: installCommand("codex", "win32") });
    children[0]!.emit("close", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(env["PATH"]).toBe("C:\\Windows;C:\\Codex\\bin");
    expect(last().status).toBe("failed");
  });

  it.skipIf(process.platform === "win32")("stops the command and everything it started", async () => {
    const home = mkdtempSync(join(tmpdir(), "klein-setup-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const { spawn: real } = await import("node:child_process");
    const states: AgentSetupState[] = [];
    const pids: number[] = [];
    const service = new AgentSetup({
      platform: process.platform, env: process.env, home, detect: async () => [CODEX], emit: (state) => states.push(state),
      // A stand-in for the sign-in, with a child of its own.
      spawn: ((_file: string, _args: string[], options: object) => {
        const child = real("/bin/sh", ["-c", "sleep 60 & echo child $!; wait"], options);
        child.stdout!.on("data", (chunk) => pids.push(Number(/child (\d+)/.exec(String(chunk))?.[1])));
        return child;
      }) as never,
    });
    await service.start({ provider: "codex", action: "signIn", command: "codex login" });
    await vi.waitFor(() => expect(pids[0]).toBeGreaterThan(0));
    service.stop();
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe("stopped"));
    await vi.waitFor(() => expect(() => process.kill(pids[0]!, 0)).toThrow());
    // Leaving again later is fine.
    service.dispose();
  });
});
