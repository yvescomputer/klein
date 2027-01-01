// Stands in for the Claude Code CLI in restart.sh idle and remove: keeps its history as
// the real one does and answers "echo: …". "serve" leaves a process running in
// a group of its own, "wake" sets a timer for the agent, "slow …" takes
// a moment, "work" never ends, "ask" waits for an answer, "tell <chat> …" messages another chat with Klein's own thread tools.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("2.1.358 (Claude Code)");
  process.exit(0);
}
const resumed = args[args.indexOf("--resume") + 1];
const session = args.includes("--resume") ? resumed : randomUUID();
const folder = `${process.env.HOME}/.claude/projects/-work`;
mkdirSync(folder, { recursive: true });
appendFileSync("/work/agents", JSON.stringify({ pid: process.pid, session, resumed: args.includes("--resume"), args }) + "\n");

const out = (message) => process.stdout.write(JSON.stringify({ session_id: session, parent_tool_use_id: null, ...message }) + "\n");
const save = (message) => appendFileSync(`${folder}/${session}.jsonl`, JSON.stringify({ ...message, sessionId: session }) + "\n");
let mode = args[args.indexOf("--permission-mode") + 1];

async function tell(thread_id, message) {
  const config = args[args.indexOf("--mcp-config") + 1];
  const { mcpServers } = JSON.parse(config.startsWith("{") ? config : readFileSync(config, "utf8"));
  const reply = await fetch(mcpServers["klein-threads"].url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_to_thread", arguments: { thread_id, message } } }),
  });
  return JSON.stringify((await reply.json()).result.content);
}

async function turn(content) {
  const text = (typeof content === "string" ? content : content.map((part) => part.text ?? "").join("")).trim();
  save({ type: "user", message: { role: "user", content: text } });
  out({ type: "system", subtype: "init", model: "claude-test", permissionMode: mode, mcp_servers: [] });
  if (text === "serve") {
    const child = spawn("/usr/bin/sleep", ["600"], { detached: true, stdio: "ignore" });
    appendFileSync("/work/served", String(child.pid));
  }
  if (text === "wake") {
    const call = { type: "tool_use", id: "toolu_1", name: "ScheduleWakeup", input: { delaySeconds: 3600 } };
    out({ type: "assistant", message: { id: "m0", role: "assistant", content: [call], usage: {} } });
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] } });
  }
  if (text === "ask") {
    out({ type: "control_request", request_id: "ask", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "make" }, tool_use_id: "toolu_2" } });
    return;
  }
  if (text === "work") return appendFileSync("/work/working", session);
  if (text.startsWith("slow")) await new Promise((done) => setTimeout(done, 2500));
  const [, to, message] = /^tell (\S+) (.*)/.exec(text) ?? [];
  if (to) appendFileSync("/work/told", await tell(to, message));
  const reply = { id: randomUUID(), role: "assistant", content: [{ type: "text", text: `echo: ${text}` }], usage: {} };
  save({ type: "assistant", message: reply });
  out({ type: "assistant", message: reply });
  out({ type: "result", subtype: "success", is_error: false, result: `echo: ${text}`, usage: {} });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "user") return turn(message.message.content);
  if (message.type !== "control_request") return;
  const { request, request_id } = message;
  if (request.subtype === "set_permission_mode") mode = request.mode;
  const response = request.subtype === "initialize" ? { models: [{ value: "claude-test", displayName: "Claude Test" }] } : {};
  out({ type: "control_response", response: { subtype: "success", request_id, response } });
});
// Slow to go, so a chat opened meanwhile has to wait for it.
process.on("SIGTERM", () => setTimeout(() => process.exit(0), 400));
