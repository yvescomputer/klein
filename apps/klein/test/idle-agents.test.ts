import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentSession } from "@klein-kit/core";
import {
  countsAsUse, holdsSomething, IDLE_AGENT_MS, IdleAgents, MAX_HISTORY_BYTES, nothingToLose,
} from "../src/main/idle-agents.js";

const event = (value: Partial<AgentEvent> & { type: AgentEvent["type"] }) =>
  ({ provider: "claude", sessionId: "s", timestamp: 0, ...value }) as AgentEvent;

describe("ending idle agents", () => {
  interface Agent { name: string; usedAt: number }
  let agents: Agent[];
  let needed: Set<string>;
  let ended: string[];
  let asked: string[];
  let spare: (agent: Agent) => Promise<boolean>;
  /** What the window does when asked; by default it lets go at once. */
  let window: (agent: Agent) => void;
  let idle: IdleAgents<Agent>;

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000_000 });
    agents = [{ name: "a", usedAt: Date.now() }];
    needed = new Set();
    ended = [];
    asked = [];
    spare = async () => true;
    window = (agent) => void idle.release(agent, true);
    idle = new IdleAgents<Agent>({
      agents: () => agents,
      needed: ({ name }) => needed.has(name),
      spare: (agent) => spare(agent),
      ask: (agent) => {
        asked.push(agent.name);
        window(agent);
      },
      end: (agent) => {
        ended.push(agent.name);
        agents = agents.filter((other) => other !== agent);
      },
    });
  });
  afterEach(() => {
    idle.stop();
    vi.useRealTimers();
  });

  it("ends one after half an hour, and not before", async () => {
    idle.start();
    await vi.advanceTimersByTimeAsync(IDLE_AGENT_MS - 1);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ended).toEqual(["a"]);
  });

  it("starts counting again when the agent is used", async () => {
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    agents[0]!.usedAt = Date.now();
    await idle.look();
    expect(asked).toEqual([]);
  });

  it("keeps a needed one without asking the window or looking at its processes", async () => {
    needed.add("a");
    const look = vi.fn(async () => true);
    spare = look;
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    await idle.look();
    expect(look).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("keeps one whose processes or history can't be told", async () => {
    spare = async () => { throw new Error("no such file"); };
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    await idle.look();
    expect(asked).toEqual([]);
    // It isn't looked into every minute, but it is again later.
    spare = async () => true;
    await vi.advanceTimersByTimeAsync(60_000);
    await idle.look();
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await idle.look();
    expect(ended).toEqual(["a"]);
  });

  it("keeps one that got a prompt while its processes were looked at", async () => {
    spare = async (agent) => {
      agent.usedAt = Date.now();
      return true;
    };
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    await idle.look();
    expect(asked).toEqual([]);
  });

  it("checks everything again once the window has let go", async () => {
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    let answer: boolean | undefined;
    window = (agent) => {
      agent.usedAt = Date.now();
      answer = idle.release(agent, true);
    };
    await idle.look();
    expect(answer).toBe(false);
    agents[0]!.usedAt = 0;
    window = (agent) => {
      needed.add("a");
      answer = idle.release(agent, true);
    };
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await idle.look();
    expect(asked).toEqual(["a", "a"]);
    expect(answer).toBe(false);
    expect(ended).toEqual([]);
  });

  it("takes no for an answer, and goes on to the next one at once", async () => {
    agents.push({ name: "b", usedAt: 0 });
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    window = (agent) => void idle.release(agent, agent.name === "b");
    await idle.look();
    expect(asked).toEqual(["a", "b"]);
    expect(ended).toEqual(["b"]);
  });

  it("ends nothing the window didn't agree to in time, or that nobody asked about", async () => {
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    const [agent] = agents;
    expect(idle.release(agent!, true)).toBe(false);
    window = () => undefined;
    const looked = idle.look();
    await vi.advanceTimersByTimeAsync(10_000);
    await looked;
    expect(idle.release(agent!, true)).toBe(false);
    expect(ended).toEqual([]);
  });

  it("asks about one at a time", async () => {
    agents.push({ name: "b", usedAt: 0 });
    vi.advanceTimersByTime(IDLE_AGENT_MS);
    window = () => undefined;
    const looked = idle.look();
    await vi.advanceTimersByTimeAsync(0);
    void idle.look();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["a"]);
    // An answer about another one doesn't count either.
    expect(idle.release(agents[1]!, true)).toBe(false);
    expect(idle.release(agents[0]!, true)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    await looked;
    expect(asked).toEqual(["a", "b"]);
    expect(ended).toEqual(["a"]);
  });
});

describe("what an agent's events say", () => {
  it("doesn't take an account's limits, sent to every chat, for work", () => {
    expect(countsAsUse(event({ type: "limits.updated", limits: [] }))).toBe(false);
    expect(countsAsUse(event({ type: "unknown" }))).toBe(false);
    expect(countsAsUse(event({ type: "message.delta", text: "" }))).toBe(true);
    expect(countsAsUse(event({ type: "turn.completed" }))).toBe(true);
  });

  it("keeps an agent that can wake by itself, also when a sub-agent of it set that up", () => {
    for (const name of ["ScheduleWakeup", "CronCreate", "Monitor", "EnterWorktree"]) {
      expect(holdsSomething(event({ type: "tool.started", tool: { id: "1", name, input: {} } as never }))).toBe(true);
      expect(holdsSomething(event({ type: "tool.started", subagentId: "x", tool: { id: "1", name, input: {} } as never }))).toBe(true);
    }
    expect(holdsSomething(event({ type: "tool.started", tool: { id: "1", name: "Bash", input: {} } as never }))).toBe(false);
  });

  it("keeps an agent the user allowed something for the session", () => {
    expect(holdsSomething(event({ type: "permission.resolved", requestId: "1", behavior: "allow", scope: "session" }))).toBe(true);
    expect(holdsSomething(event({ type: "permission.resolved", requestId: "1", behavior: "allow", scope: "once" }))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("what would be lost with a Claude agent", () => {
  const children: ChildProcess[] = [];
  let id: string;
  let config: string;
  let history: string;
  const saved = process.env["CLAUDE_CONFIG_DIR"];

  beforeEach(async () => {
    id = randomUUID();
    config = await mkdtemp(join(tmpdir(), "klein-idle-"));
    process.env["CLAUDE_CONFIG_DIR"] = config;
    await mkdir(join(config, "projects", "-project"), { recursive: true });
    history = join(config, "projects", "-project", `${id}.jsonl`);
    await writeFile(history, `{"type":"user","message":{"role":"user","content":"hi"}}\n`);
  });
  afterEach(async () => {
    if (saved === undefined) delete process.env["CLAUDE_CONFIG_DIR"];
    else process.env["CLAUDE_CONFIG_DIR"] = saved;
    for (const child of children.splice(0)) {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* It ended. */ }
    }
    await rm(config, { recursive: true, force: true });
  });

  /** An agent as Klein starts one: the leader of its own group, with an MCP server in it. */
  async function agent(script = "sleep 60 & wait", env: Record<string, string> = {}): Promise<AgentSession> {
    const child = spawn("sh", ["-c", `${script}`], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...env } });
    children.push(child);
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { provider: "claude", raw: () => ({ child }) } as unknown as AgentSession;
  }

  it("is nothing when only its MCP servers run and its history is saved", async () => {
    expect(await nothingToLose(await agent(), id)).toBe(true);
  });

  it("is a dev server its shell started, in a group of its own", async () => {
    const node = JSON.stringify(process.execPath);
    const session = await agent(`${node} -e 'require("child_process").spawn("sleep",["60"],{detached:true,stdio:"ignore"});setInterval(()=>{},1e3)'`);
    await vi.waitFor(async () => expect(await nothingToLose(session, id)).toBe(false), { timeout: 5000 });
  });

  it.skipIf(process.platform !== "linux")("is a dev server that outlived the shell it came from", async () => {
    const session = await agent();
    expect(await nothingToLose(session, id)).toBe(true);
    await agent("sleep 60", { CLAUDE_CODE_SESSION_ID: id });
    expect(await nothingToLose(session, id)).toBe(false);
  });

  it("is a conversation that was never saved, or is too long to read back in quickly", async () => {
    const session = await agent();
    expect(await nothingToLose(session, randomUUID())).toBe(false);
    await truncate(history, MAX_HISTORY_BYTES + 1);
    expect(await nothingToLose(session, id)).toBe(false);
  });

  it("is a schedule from before the agent last started", async () => {
    const call = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t","name":"CronCreate","input":{}}]}}\n`;
    // Across the boundary the file is read at.
    await writeFile(history, `${" ".repeat(1024 * 1024 - call.indexOf("Cron") - 2)}${call}`);
    expect(await nothingToLose(await agent(), id)).toBe(false);
  });

  it("isn't the definition of a tool it never called", async () => {
    await writeFile(history, `{"tools":[{"name":"CronCreate","description":"Schedule a prompt"}]}\n`);
    expect(await nothingToLose(await agent(), id)).toBe(true);
  });

  it("is anything about an agent that is gone", async () => {
    const session = await agent("true");
    expect(await nothingToLose(session, id)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("what would be lost with a Codex thread", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-idle-"));
    await writeFile(join(dir, "rollout.jsonl"), "{}\n");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const thread = (answers: Record<string, unknown>) => {
    const all: Record<string, unknown> = {
      "thread/read": { thread: { path: join(dir, "rollout.jsonl"), ephemeral: false, status: { type: "idle" } } },
      "thread/backgroundTerminals/list": { data: [] },
      "thread/goal/get": { goal: null },
      ...answers,
    };
    return {
      provider: "codex",
      raw: () => ({
        request: async (method: string) => {
          if (all[method] === undefined) throw new Error(`unknown method ${method}`);
          return all[method];
        },
      }),
    } as unknown as AgentSession;
  };

  it("is nothing when it is saved, idle and runs nothing", async () => {
    expect(await nothingToLose(thread({}), randomUUID())).toBe(true);
    expect(await nothingToLose(thread({ "thread/goal/get": { goal: { status: "complete" } } }), randomUUID())).toBe(true);
  });

  it.each([
    ["a background terminal", { "thread/backgroundTerminals/list": { data: [{ processId: "1" }] } }],
    ["a goal it still works on", { "thread/goal/get": { goal: { status: "active" } } }],
    ["a turn", { "thread/read": { thread: { path: "/x", status: { type: "active" } } } }],
    ["a thread kept only in memory", { "thread/read": { thread: { path: null, ephemeral: true, status: { type: "idle" } } } }],
    ["a missing history", { "thread/read": { thread: { path: "/no/such/file", status: { type: "idle" } } } }],
  ])("is %s", async (_what, answers) => {
    expect(await nothingToLose(thread(answers), randomUUID())).toBe(false);
  });

  it("can't be told by a Codex too old to be asked", async () => {
    await expect(nothingToLose(thread({ "thread/backgroundTerminals/list": undefined }), randomUUID())).rejects.toThrow();
  });
});

it("never takes another agent's word for it", async () => {
  expect(await nothingToLose({ provider: "pi", raw: () => ({}) } as unknown as AgentSession, "x")).toBe(false);
});
