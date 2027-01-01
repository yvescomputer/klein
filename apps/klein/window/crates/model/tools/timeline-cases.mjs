// Runs the window's own timeline code over made-up chats and writes what went in and what came out, for
// `tests/timeline_cases.rs` to do the same with the Rust code.
//   node tools/timeline-cases.mjs [chats] [seed] [file]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { MODEL, load } from "./bundle.mjs";

const [chats = "24", seed = "1", file = join(MODEL, "tests/data/timeline-cases.json")] = process.argv.slice(2);

const m = await load(`
  export * from "./timeline.js";
  export { groupTimeline, splitTurns, summarizeGroup, entryAction, toolDetail, currentStep, editDiffs, hasExtraInput, extraInput } from "./workgroups.js";
  export { turnResult, blockResult, lastResultLabel } from "./turn-result.js";
  export { applyEventsToTab, draftTab, toPersisted } from "./state.js";
  export { listWorkflows, workflowGroups, workflowMarks, workflowProgress, workflowSummary, shownAgent } from "./workflows.js";
  export { attentionOf, attentionLine, awaitingApproval } from "./attention.js";
  export { compactTimeline } from "../shared/timeline.js";
`);

let state = Number(seed) >>> 0;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
}
const pick = (list) => list[Math.floor(random() * list.length)];
const maybe = (chance) => random() < chance;
const some = (most) => Math.floor(random() * (most + 1));

const WORDS = ["Reading ", "the ", "file\n", "naïve ", "😀 ", "**bold** ", "`code` ", "", " ", "done.", "\n\n", "Ünï "];
const words = (most = 4) => Array.from({ length: some(most) }, () => pick(WORDS)).join("");
const PATHS = ["/Users/demo/app/src/a.ts", "src/b.ts", "README.md", "/Users/demo/app/test/a.test.ts", "C:\\app\\c.rs"];

const TOOLS = [
  () => ({ name: "Bash", kind: "shell", input: { command: pick(["pnpm test", "cargo test -p x", "ls -la", "git status", "vitest run a.test.ts"]), ...(maybe(0.3) ? { description: "Run it" } : {}) } }),
  () => ({ name: "Read", kind: "file_read", input: { file_path: pick(PATHS), ...(maybe(0.3) ? { offset: 10, limit: 20 } : {}) } }),
  () => ({ name: "Edit", kind: "file_edit", input: { file_path: pick(PATHS), old_string: "a\nb\nc", new_string: pick(["a\nB\nc", "", "a\nb\nc\nd"]) } }),
  () => ({ name: "MultiEdit", kind: "file_edit", input: { file_path: pick(PATHS), edits: [{ old_string: "x", new_string: "y" }, { old_string: "1", new_string: "2" }] } }),
  () => ({ name: "apply_patch", kind: "file_edit", title: pick(PATHS), input: { changes: [{ path: pick(PATHS), kind: "modify", diff: "@@ -1 +1 @@\n-a\n+b" }, { path: pick(PATHS), kind: "create" }] } }),
  () => ({ name: "Grep", kind: "search", input: { pattern: "foo.*bar", path: pick(PATHS) } }),
  () => ({ name: "WebFetch", kind: "web", input: { url: "https://example.com/a?b=1" } }),
  () => ({ name: "mcp__klein__browser_open", kind: "mcp", input: { url: "https://example.com" } }),
  () => ({ name: "mcp__linear__list_issues", kind: "mcp", input: { limit: 3, query: "x" } }),
  () => ({ name: "Mystery", kind: "other", title: maybe(0.5) ? "Something else" : undefined, input: pick([null, "text", 3, {}, { a: { b: [1, 2.5] } }]) }),
];
const OUTPUT = ["ok\n", "Tests  3 passed (3)\n", "Tests  1 failed | 2 passed (3)\n", "test result: ok. 4 passed; 0 failed; 0 ignored\n", "…", "line\r\n", ""];

function request(id) {
  const kind = pick(["shell", "file_edit", "question", "other"]);
  return {
    id, kind, title: pick(["Run ls", "Edit a file", "Which one?"]),
    ...(kind === "shell" ? { command: "ls -la" } : {}),
    ...(kind === "question" ? { questions: [
      { id: "q1", question: "Which?", options: [{ label: "A" }, { label: "B", description: "the other" }], ...(maybe(0.3) ? { secret: true } : {}) },
    ] } : {}),
  };
}

/** One chat: events as an agent sends them, and now and then something only a broken or restarted one would. */
function makeChat(index) {
  const sessionId = `s${index}`;
  let clock = 1_700_000_000_000 + index * 1_000_000;
  let turns = 0, tools = 0, agents = 0, asks = 0, runs = 0;
  let turnId;
  const open = { tools: [], agents: [], asks: [], runs: [] };
  const local = maybe(0.7);
  const tab = { ...m.draftTab("p1", "local"), id: `t${index}`, chatId: `c${index}`, sessionId, provider: pick(["claude", "codex"]), status: "live", title: "A chat", local, models: [] };
  const event = (type, fields = {}) => {
    clock += some(4) * 700;
    const agent = open.agents.length > 0 && maybe(0.35) ? pick(open.agents) : undefined;
    const own = fields.subagentId !== undefined || ["subagent.started", "subagent.completed"].includes(type);
    const nests = /^(tool|message|reasoning|checklist|permission)/.test(type);
    return {
      type, provider: tab.provider, sessionId, timestamp: clock,
      ...(turnId !== undefined && maybe(0.95) ? { turnId } : {}),
      ...(agent !== undefined && nests && !own ? { subagentId: agent } : {}),
      ...fields,
    };
  };
  const begin = () => {
    turnId = `turn-${index}-${turns += 1}`;
    const input = { role: "user", text: pick(["Fix the bug", "And now?", "  ", "Look at @src/b.ts\nplease"]), turnId, at: clock };
    if (maybe(0.15)) input.from = { chatId: "other", title: "Other chat", ...(maybe(0.5) ? { report: true } : {}) };
    return [{ event: event("turn.started", { turnId }), input }];
  };
  const end = () => {
    const done = maybe(0.75)
      ? event("turn.completed", { turnId, result: { turnId, text: words(), stopReason: pick(["completed", "completed", "interrupted", "error", "limit"]), filesChanged: [], ...(maybe(0.3) ? { usage: { contextUsed: 10, contextWindow: 100 } } : {}) } })
      : event("turn.failed", { turnId, error: { message: "stream disconnected", ...(maybe(0.3) ? { code: "x" } : {}) } });
    turnId = undefined;
    open.tools = [];
    return [{ event: done }];
  };
  /** A run of many agents: it begins, one of its agents does or gets on, it tells its board something, or it ends. */
  const ofRun = () => {
    const run = pick(open.runs);
    if (run === undefined || maybe(0.08)) {
      const type = pick(["workflow", "swarm", "ultra"]);
      const info = { id: `run-${runs += 1}`, native: true, background: true, kind: "workflow", ...(maybe(0.7) ? { name: "Review it" } : {}),
        workflow: { type, ...(type === "workflow" ? { phases: [{ title: "Scan" }, { title: "Report" }] } : {}) } };
      open.runs.push({ info, agents: [] });
      return [{ event: event("subagent.started", { subagent: info }) }];
    }
    const { info, agents: own } = run;
    const roll = random();
    const agent = pick(own);
    if (agent === undefined || roll < 0.35) {
      const next = { id: `${info.id}:${own.length}`, name: `worker ${own.length}`, native: true, model: "opus", ...(maybe(0.6) ? { phase: some(2) } : {}), ...(maybe(0.5) ? { task: "Look around" } : {}) };
      own.push(next);
      return [{ event: event("subagent.started", { subagent: next, subagentId: info.id, ...(maybe(0.5) ? { state: pick(["queued", "running", "waiting"]) } : {}) }) }];
    }
    if (roll < 0.65) return [{ event: event("subagent.updated", { subagent: agent, subagentId: info.id, ...(maybe(0.7) ? { state: pick(["queued", "running", "waiting"]) } : {}), ...(maybe(0.6) ? { usage: { toolCalls: some(9), ...(maybe(0.3) ? { tokens: 1200 } : {}) } } : {}) }) }];
    if (roll < 0.75) return [{ event: event("workflow.message", { author: pick(["@a", "@b"]), text: words(), at: clock, ...(maybe(0.3) ? { brief: true } : {}), subagentId: pick([info.id, "gone"]) }) }];
    if (roll < 0.9) return [{ event: event("subagent.completed", { subagent: agent, subagentId: info.id, outcome: pick(["success", "error", "canceled"]), ...(maybe(0.6) ? { summary: words() } : {}) }) }];
    if (roll < 0.95) return [{ event: event("subagent.updated", { subagent: info, state: "running" }) }];
    return [{ event: event("subagent.completed", { subagent: info, outcome: pick(["success", "error", "canceled"]) }) }];
  };
  const step = () => {
    if (turnId === undefined && maybe(0.7)) return begin();
    const roll = random();
    if (roll < 0.2) return [{ event: event("message.delta", { text: words() }) }];
    if (roll < 0.25) return [{ event: event("message.completed", { text: words() }) }];
    if (roll < 0.28) return [{ event: event("reasoning.started") }];
    if (roll < 0.36) return [{ event: event("reasoning.delta", { text: words() }) }];
    if (roll < 0.39) return [{ event: event("reasoning.completed", maybe(0.5) ? { text: words() } : {}) }];
    if (roll < 0.54) {
      const id = `tool-${maybe(0.05) ? 1 : tools += 1}`;
      open.tools.push(id);
      return [{ event: event("tool.started", { tool: { id, ...pick(TOOLS)() } }) }];
    }
    if (roll < 0.64) return [{ event: event("tool.output", { toolId: pick(open.tools) ?? "gone", chunk: pick(OUTPUT) }) }];
    if (roll < 0.76) {
      const toolId = open.tools.shift() ?? "gone";
      return [{ event: event("tool.completed", { toolId, outcome: pick(["success", "success", "error", "canceled"]), ...(maybe(0.3) ? { result: pick(["text", { a: 1 }, null, [1, "b"]]) } : {}) }) }];
    }
    if (roll < 0.77 || (open.runs.length > 0 && roll < 0.8)) return ofRun();
    if (roll < 0.8) {
      const id = `agent-${agents += 1}`;
      const parent = maybe(0.3) ? pick(open.agents) : undefined;
      open.agents.push(id);
      return [{ event: event("subagent.started", { ...(parent !== undefined ? { subagentId: parent } : {}), subagent: {
        id, native: maybe(0.8), ...(maybe(0.7) ? { name: "explorer", task: "Look around" } : {}), ...(maybe(0.4) ? { background: true } : {}), ...(maybe(0.2) ? { kind: "shell" } : {}),
      } }) }];
    }
    if (roll < 0.84) {
      const id = open.agents.shift() ?? "gone";
      return [{ event: event("subagent.completed", { subagent: { id, native: true }, outcome: pick(["success", "error", "canceled"]), ...(maybe(0.6) ? { summary: words() } : {}) }) }];
    }
    if (roll < 0.87) {
      const id = `ask-${asks += 1}`;
      open.asks.push(id);
      return [{ event: event("permission.requested", { request: request(id) }) }];
    }
    if (roll < 0.9) {
      const requestId = open.asks.shift() ?? "gone";
      return [{ event: event("permission.resolved", { requestId, behavior: pick(["allow", "deny", "canceled"]), ...(maybe(0.3) ? { scope: "session" } : {}), ...(maybe(0.3) ? { answers: { q1: ["A"] } } : {}) }) }];
    }
    if (roll < 0.92) return [{ event: event("checklist.updated", { source: "plan", items: Array.from({ length: some(3) }, (_, at) => ({ text: `Step ${at}`, status: pick(["pending", "in_progress", "completed"]) })) }) }];
    if (roll < 0.94) return [{ event: event("notice", { level: pick(["info", "warning", "error"]), message: pick(["Compacted", "Slow network"]), ...(maybe(0.3) ? { key: "k" } : {}) }) }];
    if (roll < 0.95) return [{ event: event("file.changed", { changes: [{ path: pick(PATHS), kind: "modify", diff: "@@ -1 +1 @@\n-a\n+b" }] }) }];
    if (roll < 0.96) return [{ event: event("usage.updated", { usage: { inputTokens: 5, contextUsed: 50, contextWindow: 200 } }) }];
    if (roll < 0.965) return [{ event: event("model.changed", { model: "opus" }) }];
    if (roll < 0.97) return [{ event: event("mode.changed", { mode: "auto" }) }];
    if (roll < 0.975) return [{ event: event("session.error", { error: { message: "lost it" } }) }];
    if (roll < 0.98 && turnId !== undefined) {
      const queued = `turn-${index}-${turns += 1}`;
      const into = turnId;
      return [
        { event: event("turn.queued", { turnId: queued, position: 1 }), input: { role: "user", text: "Also this", turnId: queued, at: clock } },
        ...(maybe(0.7) ? [{ event: event("turn.steered", { turnId: queued, intoTurnId: into }) }] : []),
      ];
    }
    return turnId === undefined ? begin() : end();
  };
  const other = (now) => {
    const last = now.items.findLast((item) => item.kind === "user" && item.turnId !== undefined);
    const card = now.items.findLast((item) => item.kind === "permission" && item.resolved === undefined);
    const roll = random();
    clock += 1;
    if (roll < 0.25 && last !== undefined) {
      return { op: "addChanges", args: [{ sessionId, turnId: last.turnId, source: "git", restorable: maybe(0.7), files: [{ path: pick(PATHS), status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" }] }] };
    }
    if (roll < 0.45 && card !== undefined) {
      return { op: "resolvePermission", args: [card.request.id, pick([{ resolved: "allow", scope: "session" }, { resolved: "deny" }, { responding: true }, { resolved: "allow", answers: { q1: ["B"] } }])] };
    }
    if (roll < 0.6) return { op: "restoreTimeline", args: [] };
    if (roll < 0.7) return { op: "settleTimeline", args: [clock] };
    if (roll < 0.8) return { op: "settleTurn", args: [clock] };
    if (roll < 0.9) return { op: "expirePermissions", args: [maybe(0.5)] };
    return { op: "reopenTurn", args: [] };
  };
  return { tab, step, other, clock: () => clock };
}

const ids = (rows) => rows.map((row) => row.kind === "group"
  ? { id: row.id, entries: row.entries.map((entry) => entry.id) }
  : { id: row.id, kind: row.kind, ...(row.repeats !== undefined && row.repeats > 1 ? { repeats: row.repeats } : {}) });

function toolsOf(items) {
  return items.flatMap((item) => (item.kind === "tool" ? [item] : item.kind === "subagent" ? toolsOf(item.items) : []));
}

function look(tab) {
  const { items } = tab;
  const meta = m.getTimelineMeta(items);
  const rows = m.groupTimeline(items);
  const turns = m.splitTurns(rows, tab.running);
  const groups = rows.filter((row) => row.kind === "group");
  const last = turns.at(-1);
  return {
    tab,
    compact: m.compactTimeline(items),
    meta: {
      pending: meta.pendingPermission?.id, open: meta.openPermissionIds, running: meta.runningSubagents, any: meta.hasSubagents,
      end: meta.lastTurnEnd, prompts: meta.promptHistory, changes: meta.latestChangesId, restorable: items.filter((item) => meta.restorableUserIds.has(item.id)).map((item) => item.id),
    },
    rows: ids(rows),
    turns: turns.map((turn) => ({
      user: turn.user?.id, origin: turn.origin?.id, cutAt: turn.cutAt, earlier: turn.earlier?.map((block) => block.user?.id ?? null) ?? [],
      work: ids(turn.work), late: turn.late ?? [], tail: ids(turn.tail), running: turn.running,
    })),
    groups: groups.map((group) => [m.summarizeGroup(group.entries, false), m.summarizeGroup(group.entries, true)]),
    tools: toolsOf(items).map((tool) => [m.entryAction(tool), m.toolDetail(tool), m.hasExtraInput(tool), m.extraInput(tool), m.editDiffs(tool.input)]),
    runs: m.listWorkflows(items).map((run) => ({
      groups: m.workflowGroups(run).map((group) => [group.title ?? null, group.progress ?? null, group.agents.map((agent) => agent.subId)]),
      marks: m.workflowMarks(run).map((mark) => [mark.standing, mark.weight]),
      progress: m.workflowProgress(run), summary: m.workflowSummary(run), shown: m.shownAgent(run)?.subId ?? null,
    })),
    step: m.currentStep(rows),
    result: m.turnResult(rows),
    block: last === undefined ? undefined : m.blockResult(last.work, last.earlier, last.user),
    label: m.lastResultLabel(items),
    attention: m.attentionOf(tab),
    line: m.attentionLine(tab),
    awaiting: m.awaitingApproval(tab),
    persisted: m.toPersisted([tab]),
  };
}

const cases = [];
for (let index = 0; index < Number(chats); index += 1) {
  const chat = makeChat(index);
  let { tab } = chat;
  const steps = [];
  const one = { tab, steps };
  for (let round = 0; round < 6; round += 1) {
    for (let at = 0; at < 4; at += 1) {
      if (maybe(0.12)) {
        const call = chat.other(tab);
        const at = chat.clock();
        const items = m[call.op](call.op === "restoreTimeline" ? JSON.parse(JSON.stringify(tab.items)) : tab.items, ...call.args);
        tab = { ...tab, items };
        steps.push({ ...call, now: at });
      } else {
        const events = Array.from({ length: 1 + some(4) }, () => chat.step()).flat();
        const active = maybe(0.5);
        const now = chat.clock();
        Date.now = () => now;
        tab = m.applyEventsToTab(tab, events, active);
        steps.push({ events, active, now });
      }
    }
    steps.push({ look: JSON.parse(JSON.stringify(look(tab))) });
  }
  cases.push(one);
}
writeFileSync(file, `[\n${cases.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`);
