import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, McpAccount, McpServerConfig, ProviderId } from "@klein-kit/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpProblems } from "../src/main/mcp-problems.js";
import type { McpServerSetting } from "../src/shared/ipc.js";

const DOCS: McpServerConfig = { name: "acme-docs", url: "https://mcp.example.test", env: { TOKEN: "made-up-secret" } };

describe("McpProblems", () => {
  let dir: string;
  let settings: McpServerSetting[];
  let problems: McpProblems;
  const open = () => new McpProblems(join(dir, "mcp-problems.json"), () => settings);
  const from = (provider: ProviderId) => ({ provider, sessionId: "s", timestamp: 0 });
  const problem = (kind: "sign-in" | "failed", { provider = "claude", account, server = "acme-docs", why = "" }:
    { provider?: ProviderId; account?: McpAccount; server?: string; why?: string } = {}): AgentEvent => ({
    ...from(provider), type: "notice", level: "warning",
    message: `MCP server "${server}" ${kind === "sign-in" ? "needs you to sign in" : "failed to start"}${why}`,
    mcp: { server, problem: kind, ...(account ? { account } : {}) },
  });
  const connected = (provider: ProviderId = "claude", account?: McpAccount): AgentEvent =>
    ({ ...from(provider), type: "mcp.connected", server: "acme-docs", ...(account ? { account } : {}) });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "klein-mcp-"));
    settings = [{ ...DOCS, enabled: true }];
    problems = open();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("tells a problem in one chat, also after a restart", () => {
    expect(problems.tells(problem("sign-in"), [DOCS])).toBe(true);
    expect(problems.tells(problem("sign-in"), [DOCS])).toBe(false);
    problems = open();
    expect(problems.tells(problem("sign-in"), [DOCS])).toBe(false);
    expect(problems.standing()).toEqual([{ server: "acme-docs", provider: "claude", message: "needs you to sign in" }]);
  });

  it("tells it again once the server has worked in between, or has another problem", () => {
    problems.tells(problem("sign-in"), [DOCS]);
    expect(problems.tells(connected(), [DOCS])).toBe(false);
    expect(problems.standing()).toEqual([]);
    expect(open().tells(problem("sign-in"), [DOCS])).toBe(true);
    problems.tells(problem("sign-in"), [DOCS]);
    expect(problems.tells(problem("failed"), [DOCS])).toBe(true);
    // The same problem in other words isn't news, but Settings shows the latest.
    expect(problems.tells(problem("failed", { why: ": connection refused" }), [DOCS])).toBe(false);
    expect(problems.standing()).toMatchObject([{ message: "failed to start: connection refused" }]);
  });

  it("keeps agents and their accounts apart", () => {
    const work = { id: "a-1", name: "Work" };
    expect(problems.tells(problem("sign-in"), [DOCS])).toBe(true);
    expect(problems.tells(problem("sign-in", { provider: "codex" }), [DOCS])).toBe(true);
    expect(problems.tells(problem("sign-in", { account: work }), [DOCS])).toBe(true);
    problems.tells(connected("claude", work), [DOCS]);
    expect(problems.tells(problem("sign-in"), [DOCS])).toBe(false);
    expect(problems.tells(problem("sign-in", { account: work }), [DOCS])).toBe(true);
    expect(problems.standing().map(({ provider, account }) => [provider, account])).toEqual([
      ["claude", undefined], ["codex", undefined], ["claude", "Work"],
    ]);
    problems.forgetAccount("a-1");
    expect(open().standing()).toHaveLength(2);
  });

  it("starts over for a server set up differently, whatever chats on the old setup find", () => {
    problems.tells(problem("sign-in"), [DOCS]);
    const moved = { ...DOCS, url: "https://new.example.test" };
    settings = [{ ...moved, enabled: true }];
    expect(problems.standing()).toEqual([]);
    expect(problems.tells(problem("sign-in"), [moved])).toBe(true);
    problems.tells(connected(), [DOCS]);
    expect(problems.tells(problem("sign-in"), [moved])).toBe(false);
  });

  it("shows nothing for a server that is off or gone, and forgets the gone one", () => {
    problems.tells(problem("sign-in"), [DOCS]);
    settings = [{ ...DOCS, enabled: false }];
    expect(problems.standing()).toEqual([]);
    const other = { name: "acme-tasks", command: "acme-tasks" };
    settings = [{ ...other, enabled: true }];
    problems.tells(problem("failed", { server: "acme-tasks" }), [other]);
    expect(readFileSync(join(dir, "mcp-problems.json"), "utf8")).not.toContain("acme-docs");
  });

  it("leaves every other event alone, Klein's own servers and other computers' sessions included", () => {
    const klein = { name: "klein-computer", url: "http://127.0.0.1:1/mcp/token" };
    for (let chat = 0; chat < 2; chat += 1) {
      expect(problems.tells(problem("failed", { server: "klein-computer" }), [klein])).toBe(true);
      expect(problems.tells(problem("failed"))).toBe(true);
      expect(problems.tells({ ...from("claude"), type: "notice", level: "warning", message: "Retrying" }, [DOCS])).toBe(true);
      expect(problems.tells({ ...from("claude"), type: "turn.started" }, [DOCS])).toBe(true);
    }
    expect(problems.standing()).toEqual([]);
  });

  it("keeps no address or secret, and starts empty from a file it can't read", () => {
    problems.tells(problem("sign-in"), [DOCS]);
    const file = join(dir, "mcp-problems.json");
    expect(readFileSync(file, "utf8")).not.toMatch(/made-up-secret|example\.test/);
    for (const text of ["{", "{}", '[null,{"provider":"claude"}]']) {
      writeFileSync(file, text);
      expect(open().standing()).toEqual([]);
    }
  });
});
