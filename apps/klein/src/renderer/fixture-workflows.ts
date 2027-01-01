import type { AgentEvent, ProviderId, SubagentInfo, ToolKind } from "@klein-kit/core";
import { applyEvent, nextId, type TimelineItem } from "./timeline.js";

type Step = [name: string, kind: ToolKind, input: Record<string, string>];
interface FixtureAgent {
  name: string;
  phase?: number;
  /** Seconds ago it began, and ended; neither for one that hasn't. */
  from?: number;
  to?: number;
  outcome?: "success" | "error";
  waiting?: boolean;
  task?: string;
  summary?: string;
  steps?: Step[];
  tools?: number;
}
interface FixtureRun {
  title: string;
  prompt: string;
  says: string;
  info: Omit<SubagentInfo, "id" | "native">;
  model: string;
  agents: FixtureAgent[];
  posts?: [author: string, text: string, brief?: true][];
}

const read = (path: string): Step => ["Read", "file_read", { file_path: path }];
const edit = (path: string): Step => ["Edit", "file_edit", { file_path: path, old_string: "a", new_string: "b" }];
const bash = (command: string): Step => ["Bash", "shell", { command }];
const grep = (pattern: string): Step => ["Grep", "search", { pattern }];

const RUNS: Partial<Record<ProviderId, FixtureRun>> = {
  claude: {
    title: "Review the sync engine before 2.0",
    prompt: "Use a workflow to review the sync engine before 2.0. Check every finding before you report it.",
    says: "I'll scan four areas in parallel, have a second agent try to disprove each finding, then write up what holds.",
    info: { name: "Review the sync engine", workflow: { type: "workflow", phases: [{ title: "Scan" }, { title: "Verify" }, { title: "Report" }] } },
    model: "claude-opus-5-6",
    agents: [
      { name: "Conflict handling", phase: 0, from: 252, to: 156, outcome: "success", tools: 23, summary: "Two writes in the same millisecond keep the older one: `merge.ts` compares with `<=`." },
      { name: "Offline queue", phase: 0, from: 252, to: 178, outcome: "success", tools: 14, summary: "The queue is replayed twice after a crash between send and ack." },
      { name: "Retry and backoff", phase: 0, from: 251, to: 193, outcome: "success", tools: 9, summary: "No findings. The backoff is capped and has jitter." },
      { name: "Clock drift", phase: 0, from: 251, to: 135, outcome: "success", tools: 19, summary: "A device 5 minutes ahead wins every conflict." },
      {
        name: "Check conflict handling", phase: 1, from: 155, tools: 17,
        task: "Try to disprove each conflict-handling finding. Reproduce it with a test before you call it confirmed.",
        steps: [read("src/sync/merge.ts"), grep("resolveConflict"), edit("test/merge.test.ts"), bash("pnpm vitest run merge")],
      },
      { name: "Check the offline queue", phase: 1, from: 177, to: 82, outcome: "success", tools: 12, summary: "Confirmed with a test that kills the process between send and ack." },
      { name: "Check clock drift", phase: 1, from: 133, tools: 8, task: "Try to disprove the clock-drift finding.", steps: [grep("Date.now"), read("src/sync/clock.ts")] },
      { name: "Write the report", phase: 2, task: "Write up the findings that held, worst first." },
    ],
  },
  codex: {
    title: "Cold start got slower",
    prompt: "Cold start got slower since 1.4. Find out why and fix it.",
    says: "I've split this up: one agent bisects while the others trace the launch, measure the bundle and try Windows.",
    info: { workflow: { type: "ultra" } },
    model: "gpt-6.3-astra",
    agents: [
      { name: "trace_launch", from: 187, to: 99, outcome: "success", tools: 12, summary: "The settings file is read three times before the first paint." },
      { name: "bisect_1_4", from: 172, tools: 31, steps: [read("scripts/bench.sh"), bash("git bisect start main v1.4"), bash("git bisect run ./bench.sh")] },
      { name: "measure_bundle", from: 186, to: 130, outcome: "success", tools: 7, summary: "The bundle grew by 1.1 MB, most of it the chart library." },
      { name: "profile_windows", from: 185, to: 141, outcome: "error", tools: 3, summary: "No Windows machine is connected." },
      { name: "draft_lazy_import", from: 79, tools: 9, steps: [read("src/main/boot.ts"), edit("src/main/boot.ts")] },
    ],
  },
  antigravity: {
    title: "Port the notebook exporter",
    prompt: "/swarm Port the notebook exporter to the new document model.",
    says: "The swarm is running. Each worker owns its own files, and @verifier checks the work as it lands.",
    info: { name: "Port the notebook exporter", workflow: { type: "swarm" } },
    model: "gemini-4-neon-high",
    agents: [
      { name: "@parser", from: 318, waiting: true, tools: 22, task: "Own src/export/parse.ts. Give cells typed metadata.", steps: [read("src/export/parse.ts"), edit("src/export/parse.ts")] },
      {
        name: "@renderer", from: 309, tools: 41,
        task: "Own src/export/render.ts. Leave the parser alone. Done when every sample notebook renders the same as before.",
        steps: [read("src/export/render.ts"), bash("pnpm vitest run render"), edit("src/export/render.ts")],
      },
      { name: "@api-tests", from: 307, tools: 18, task: "Cover the export endpoint.", steps: [bash("pnpm vitest run export")] },
      { name: "@docs", from: 306, to: 177, outcome: "success", tools: 6, summary: "The export guide describes the new model." },
      { name: "@verifier", from: 112, tools: 5, task: "Check each diff as it lands.", steps: [read("src/export/parse.ts")] },
    ],
    posts: [
      ["@coordinator", "Own src/export/render.ts. Leave the parser alone.", true],
      ["@parser", "Cell metadata is typed now. @renderer can rely on `cell.kind`."],
      ["@renderer", "Using it. Tables still differ in two samples."],
      ["@verifier", "Checking the parser diff now."],
    ],
  },
};

/** A chat with a run of many agents under way, for `DEMO_FIXTURE=1 DEMO_WORKFLOW=claude` (or codex, antigravity). */
export function workflowFixture(provider: string | null): { provider: ProviderId; title: string; items: TimelineItem[] } | undefined {
  const run = provider === null ? undefined : RUNS[provider as ProviderId];
  if (run === undefined) return undefined;
  const now = Date.now();
  const id = "fixture-run";
  let items: TimelineItem[] = [
    { kind: "user", id: nextId(), text: run.prompt, at: now - 330_000, turnId: "fixture-turn" },
    { kind: "assistant", id: nextId(), text: run.says, streaming: false },
  ];
  const put = (ago: number, event: object) => {
    items = applyEvent(items, { provider: provider as ProviderId, sessionId: "s-1", raw: null, timestamp: now - ago * 1000, ...event } as AgentEvent);
  };
  const first = Math.max(...run.agents.map((agent) => agent.from ?? 0));
  put(first, { type: "subagent.started", subagent: { id, native: true, background: true, kind: "workflow", ...run.info } });
  run.agents.forEach((agent, index) => {
    const subagent: SubagentInfo = {
      id: `${id}:${index}`,
      name: agent.name,
      native: true,
      model: run.model,
      ...(agent.phase !== undefined ? { phase: agent.phase } : {}),
      ...(agent.task !== undefined ? { task: agent.task } : {}),
    };
    put(agent.from ?? first, { type: "subagent.started", subagent, subagentId: id, state: agent.from === undefined ? "queued" : "running" });
    agent.steps?.forEach(([name, kind, input], at) => {
      const tool = `${subagent.id}:${at}`;
      put(agent.from!, { type: "tool.started", tool: { id: tool, name, kind, input }, subagentId: subagent.id });
      if (at < agent.steps!.length - 1 || agent.waiting === true) put(agent.from!, { type: "tool.completed", toolId: tool, outcome: "success", subagentId: subagent.id });
    });
    put(0, { type: "subagent.updated", subagent, subagentId: id, usage: { toolCalls: agent.tools ?? 0 }, ...(agent.waiting === true ? { state: "waiting" } : {}) });
    if (agent.to !== undefined) put(agent.to, { type: "subagent.completed", subagent, subagentId: id, outcome: agent.outcome, summary: agent.summary });
  });
  run.posts?.forEach(([author, text, brief]) => put(60, { type: "workflow.message", author, text, at: now, ...(brief === true ? { brief } : {}), subagentId: id }));
  return { provider: provider as ProviderId, title: run.title, items };
}
