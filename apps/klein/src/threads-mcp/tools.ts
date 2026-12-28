// The klein-threads tools: what an agent in a chat the user started may do
// with Klein's threads (its chats). Shared by the stdio server agents run
// (server.ts) and Klein's main process, which serves the same list over HTTP
// on macOS and runs every call (main/threads.ts). No Node imports.

import { WORKING_MODE_OPTIONS } from "../shared/chat-modes.js";
import type { ToolDefinition } from "@klein-kit/computer/mcp-server";

/** The agent sees these tools as mcp__klein-threads__<tool>. */
export const THREADS_SERVER_NAME = "klein-threads";

/** Where the stdio server finds Klein's bridge socket, and the chat's token. */
export const THREADS_SOCKET_ENV = "KLEIN_THREADS_SOCKET";
export const THREADS_TOKEN_ENV = "KLEIN_THREADS_TOKEN";

export const THREADS_NOT_RUNNING =
  "Klein is not running, so its thread tools are unavailable. Tell the user; they come back once Klein runs and the chat is started again.";

export const THREADS_ACCESS_ENDED =
  "this chat's access to Klein's threads has ended (the chat was closed or Klein restarted). Ask the user to start the chat again.";

export const THREAD_TOOL_NAMES = [
  "list_machines", "run_remote", "remote_job", "stop_remote", "remote_changes",
  "list_threads",
  "read_thread",
  "start_thread",
  "review",
  "list_agents",
  "send_to_thread",
  "wait_for_thread",
  "stop_thread",
  "rename_thread",
] as const;

export type ThreadToolName = (typeof THREAD_TOOL_NAMES)[number];

/** Tools that change what another thread does; refused in read-only and plan mode. */
export const ACTING_THREAD_TOOLS: ReadonlySet<string> = new Set<ThreadToolName>(["run_remote", "stop_remote", "start_thread", "review", "send_to_thread", "stop_thread"]);

export const THREAD_AGENTS = ["claude", "codex", "opencode", "cursor", "pi", "antigravity"] as const;

/** Permission modes, least access first; a thread never starts with more than the one starting it. */
export const THREAD_MODES = WORKING_MODE_OPTIONS.map((option) => option.value);

/** Threads one thread may have working for it at once (report_back on). */
export const MAX_REPORTING_THREADS = 50;

/**
 * How many agent-started threads deep a chain of independent threads may go
 * (the user's thread starts one, which starts one, ...), so agents can't
 * keep spawning each other.
 */
export const MAX_THREAD_GENERATIONS = 3;

const MODEL = { type: "string" } as const;
const EFFORT = { type: "string" } as const;
const threadId = { type: "string" } as const;

const MACHINE = { type: "string" } as const;
const REQUIREMENTS = {
  machine: MACHINE,
  platform: { type: "string", enum: ["darwin", "linux", "win32"] },
  tools: { type: "array", items: { type: "string" } },
  specialty: { type: "string" },
  gpu_mb: { type: "integer", minimum: 1 },
} as const;

export const THREAD_TOOLS: readonly ToolDefinition<ThreadToolName>[] = [
  {
    name: "list_machines", title: "Check computers",
    description: "Machine load/GPU/tools/agents/slots (`machine` for folders, `limits`, `provider` models).",
    inputSchema: { type: "object", properties: {
      machine: MACHINE, limits: { type: "boolean" }, provider: { type: "string", enum: [...THREAD_AGENTS] },
    } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "run_remote", title: "Run remote command",
    description: "Run `command` on remote host copy (no local fallback). Returns `job_id`.",
    inputSchema: { type: "object", properties: {
      ...REQUIREMENTS, command: { type: "string" }, timeout_seconds: { type: "integer", minimum: 1, maximum: 86400 },
      artifacts: { type: "array", items: { type: "string" } }, request_id: { type: "string" },
    }, required: ["command"] },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: "remote_job", title: "Check remote job",
    description: "Check remote `job_id` status/output (`wait_seconds` <=15).",
    inputSchema: { type: "object", properties: { job_id: { type: "string" }, wait_seconds: { type: "integer", minimum: 0, maximum: 15 } }, required: ["job_id"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "stop_remote", title: "Stop remote job",
    description: "Stop remote `job_id`.",
    inputSchema: { type: "object", properties: { job_id: { type: "string" } }, required: ["job_id"] },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "remote_changes", title: "Review remote patch",
    description: "Read patch from `job_id` or `thread_id`.",
    inputSchema: { type: "object", properties: { job_id: { type: "string" }, thread_id: { type: "string" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_threads",
    title: "List threads",
    description: 'List threads (`project`: name/path/`"current"`).',
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_thread",
    title: "Read thread",
    description: "Read thread status and latest `messages`.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: threadId,
        messages: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["thread_id"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "start_thread",
    title: "Start thread",
    description: "Ask or hand work to another AI (Claude, GPT, Gemini…): a subthread (or `independent:true`) on any `agent`/`model`/`machine`; reports back automatically.",
    inputSchema: {
      type: "object",
      properties: {
        ...REQUIREMENTS,
        prompt: { type: "string" },
        project: { type: "string" },
        agent: { type: "string", enum: [...THREAD_AGENTS] },
        model: MODEL,
        effort: EFFORT,
        mode: { type: "string", enum: [...THREAD_MODES] },
        independent: { type: "boolean" },
        worktree: { type: "boolean" },
        report_back: { type: "boolean" },
        request_id: { type: "string" },
      },
      required: ["prompt"],
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  {
    name: "review",
    title: "Review changes",
    description: "Cross-provider read-only review (uncommitted or vs `base`) -> findings + verdict.",
    inputSchema: {
      type: "object",
      properties: {
        machine: MACHINE,
        focus: { type: "string" },
        base: { type: "string" },
        agent: { type: "string", enum: [...THREAD_AGENTS] },
        model: MODEL,
        effort: EFFORT,
        wait: { type: "boolean" },
        timeout_seconds: { type: "integer", minimum: 1, maximum: 1800 },
      },
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  {
    name: "list_agents",
    title: "List agents",
    description: "Other AIs you can use: installed agents, models, efforts, plan usage.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "send_to_thread",
    title: "Send to thread",
    description: "Message thread (`steer:true` steers now; wakes asleep).",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: threadId,
        message: { type: "string" },
        steer: { type: "boolean" },
      },
      required: ["thread_id", "message"],
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  {
    name: "wait_for_thread",
    title: "Wait for thread",
    description: "Wait until thread finishes/needs user; returns status, reply, files.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: threadId,
        timeout_seconds: { type: "integer", minimum: 1, maximum: 1800 },
      },
      required: ["thread_id"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "stop_thread",
    title: "Stop thread",
    description: "Stop thread's active turn.",
    inputSchema: {
      type: "object",
      properties: { thread_id: threadId },
      required: ["thread_id"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "rename_thread",
    title: "Rename thread",
    description: "Rename thread tab (default: current).",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: threadId,
        title: { type: "string", maxLength: 120 },
      },
      required: ["title"],
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  },
];

/**
 * The first line stands alone: Codex shows its model only the start of a
 * server's instructions (about 87 characters) and defers the tools, so what
 * must never be missed goes there. Kept under this length by a test.
 */
export const INSTRUCTIONS_HEADLINE = 86;

export const THREADS_INSTRUCTIONS = [
  "Ask Claude, GPT, Gemini or any other AI with start_thread, never a CLI in the shell.",
  "“Ask Claude”, “have Astra review it” or “let Gemini build it” means start_thread with that `agent`: claude (Fable, Opus, Sonnet, Haiku), codex (GPT: Astra, Sol, Terra, Luna), antigravity (Gemini); cursor, opencode and pi run several vendors' models. `model` takes a plain name like \"fable\". list_agents shows what is installed.",
  "Check list_machines to offload heavy work (start_thread/run_remote -> remote_changes).",
  "Use start_thread (not built-in subagents) for Klein threads/cross-provider work/reviews. Subthreads report back automatically—end turn instead of polling. Only start/message threads when requested and tell the user; subthreads cannot start threads. For risky steps the user allowed, quote their sentence.",
].join("\n");
