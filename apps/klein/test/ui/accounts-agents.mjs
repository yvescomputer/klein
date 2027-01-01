// Stands in for the Claude Code, Codex, Antigravity and Grok programs in
// restart.sh accounts. Each keeps its sign-in in the folder it is given, as the
// real ones do. Signing in waits for /work/browser to name who did. An account
// listed in /work/used-up has no quota left.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [program, ...args] = process.argv.slice(2);
const { HOME, CLAUDE_CONFIG_DIR, CODEX_HOME, GROK_HOME } = process.env;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (text) => process.stdout.write(`${text}\n`);
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
const given = args[args.indexOf("--gemini-dir") + 1];
const [folder, file] = {
  claude: [CLAUDE_CONFIG_DIR || `${HOME}/.claude`, "signed-in"],
  codex: [CODEX_HOME || `${HOME}/.codex`, "auth.json"],
  agent: [GROK_HOME || `${HOME}/.grok`, "signed-in"],
  agy: [args.includes("--gemini-dir") ? `${given}/antigravity-cli` : `${HOME}/.gemini`, args.includes("--gemini-dir") ? "antigravity-oauth-token" : "signed-in"],
}[program];
// Each program starts out signed in to the same person's own account.
const own = !/accounts/.test(folder);
if (own && !existsSync(`${folder}/${file}`) && !/^(auth )?login$/.test(args.join(" "))) {
  keep("sam@example.com");
}
const who = () => read(`${folder}/${file}`);

function keep(email) {
  mkdirSync(folder, { recursive: true });
  const token = `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.x`;
  writeFileSync(`${folder}/${file}`, program === "codex" ? JSON.stringify({ tokens: { id_token: token, account_id: email } })
    : file === "antigravity-oauth-token" ? JSON.stringify({ token: {}, id_token_email: email }) : email);
}

/** The browser: someone signs in there, or never does. */
async function signIn() {
  appendFileSync("/work/sign-ins", `${program} ${folder}\n`);
  while (!existsSync("/work/browser")) await wait(50);
  const email = readFileSync("/work/browser", "utf8");
  rmSync("/work/browser");
  keep(email);
}

const line = args.join(" ");
if (line === "--version") say({ claude: "2.1.358 (Claude Code)", codex: "codex-cli 9.9.9", agent: "grok 2.0.25 [unified]", agy: "1.6.7" }[program]);
else if (program === "claude" && line === "auth status --json") say(JSON.stringify({ loggedIn: who() !== undefined, email: who(), orgId: who() }));
else if (program === "codex" && line === "login status") process.exitCode = who() === undefined ? 1 : 0;
else if (program === "agent" && line.startsWith("status")) say(JSON.stringify({ isAuthenticated: who() !== undefined, email: who() }));
else if (program === "agy" && line === "login --status") {
  say(who() === undefined ? "Not signed in" : `Signed in as ${who()}`);
  process.exitCode = who() === undefined ? 1 : 0;
} else if (/^(auth )?login$/.test(line)) {
  say(`If your browser did not open, visit:\nhttps://${{ claude: "claude.ai/oauth", codex: "auth.openai.com", agent: "cursor.com/api", agy: "accounts.google.com" }[program]}/authorize?state=sample\n`);
  await signIn();
} else if (program === "agy" && args[0] === "acp") {
  createInterface({ input: process.stdin }).on("line", async (text) => {
    const { id, method } = JSON.parse(text);
    if (method === "authenticate") await signIn();
    say(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
  });
} else if (program === "claude") chat();
else process.exitCode = 1;

function chat() {
  const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : undefined;
  const session = resumed ?? randomUUID();
  const history = `${folder}/projects/-work`;
  mkdirSync(history, { recursive: true });
  appendFileSync("/work/agents", `${JSON.stringify({ pid: process.pid, account: who(), session, resumed: resumed !== undefined })}\n`);
  if (resumed !== undefined && !existsSync(`${history}/${session}.jsonl`)) {
    process.stderr.write(`No conversation found with session ID: ${session}\n`);
    process.exit(1);
  }
  const out = (message) => say(JSON.stringify({ session_id: session, parent_tool_use_id: null, ...message }));
  const save = (message) => appendFileSync(`${history}/${session}.jsonl`, `${JSON.stringify({ ...message, sessionId: session })}\n`);
  const turn = (content) => {
    const text = (typeof content === "string" ? content : content.map((part) => part.text ?? "").join("")).trim();
    save({ type: "user", message: { role: "user", content: text } });
    out({ type: "system", subtype: "init", model: "claude-test", permissionMode: args[args.indexOf("--permission-mode") + 1], mcp_servers: [] });
    const reply = (said) => {
      const message = { id: randomUUID(), role: "assistant", content: [{ type: "text", text: said }], usage: {} };
      save({ type: "assistant", message });
      const part = (event) => out({ type: "stream_event", event });
      part({ type: "message_start", message: { ...message, content: [] } });
      part({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      part({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: said } });
      out({ type: "assistant", message });
    };
    // A longer one gets somewhere before the plan runs out.
    if (text.startsWith("Migrate")) reply("The first two files are done.");
    const spent = JSON.parse(read("/work/used-up") ?? "{}")[who()];
    if (spent !== undefined) {
      out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", utilization: 1, resetsAt: spent } });
      return out({ type: "result", subtype: "success", is_error: true, result: "You've hit your usage limit", usage: {} });
    }
    const done = /^Continue the previous request/.test(text) ? "The other three are done too." : `Done: ${text}`;
    reply(done);
    out({ type: "result", subtype: "success", is_error: false, result: done, usage: {} });
  };
  createInterface({ input: process.stdin }).on("line", (text) => {
    const message = JSON.parse(text);
    if (message.type === "user") return turn(message.message.content);
    if (message.type !== "control_request") return;
    const { request, request_id } = message;
    const response = request.subtype === "initialize" ? { models: [{ value: "claude-test", displayName: "Claude Test" }] } : {};
    out({ type: "control_response", response: { subtype: "success", request_id, response } });
  });
}
