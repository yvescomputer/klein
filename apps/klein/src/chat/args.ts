import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PROVIDER_IDS } from "@klein-kit/core";
import type { PermissionMode, ProviderId, ReasoningEffort } from "@klein-kit/core";
import { MODE_OPTIONS, parseChatMode } from "../shared/chat-modes.js";
import { parseConnectLink } from "../shared/ipc.js";

export const CHAT_USAGE = `Usage: klein chat [options] [folder]

Chat with a coding agent in this terminal. The agent works in the folder
(default: the current one). Without --agent it is the agent of your latest
Klein chat in that folder, else of your latest chat anywhere, else the first
one installed.

Options:
  -a, --agent <id>       ${PROVIDER_IDS.join(", ")}
  -m, --model <id>       Model to start with (/model lists them)
  -e, --effort <level>   Reasoning effort: low, medium, high, xhigh, max…
      --mode <mode>      ${MODE_OPTIONS.map((mode) => mode.command).join(", ")}
                         (default: Klein's default for new chats)
  -r, --resume <id>      Go on with an agent session (its id is printed on exit)
  -p, --prompt <text>    Send this first
      --server <url>     Run the agent on a \`klein serve\` machine: its address,
                         or the klein://connect link it prints
      --token <token>    The server's token (or KLEIN_TOKEN)
      --fingerprint <h>  The server's certificate SHA-256
  -h, --help             Show this help

Piped input is sent as one prompt, and the reply printed:
  git diff | klein chat -p "review this"

In the chat: / for commands, @ for files, ? for keys. Alt+Enter adds a
line, Shift+Tab switches mode, Esc stops a turn, Ctrl+D quits.
`;

export interface ChatOptions {
  /** Absolute folder the agent works in (on the server, for a remote chat: as given). */
  cwd: string;
  provider?: ProviderId;
  model?: string;
  effort?: ReasoningEffort;
  mode?: PermissionMode;
  resume?: string;
  prompt?: string;
  server?: { url: string; token?: string; fingerprint?: string; name?: string };
}

export type ChatCommand = { kind: "help" } | { kind: "error"; message: string } | { kind: "chat"; options: ChatOptions };

const EFFORTS: readonly ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

export function isEffort(value: string): value is ReasoningEffort {
  return (EFFORTS as readonly string[]).includes(value);
}

export function isProvider(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

/** `klein chat`'s arguments (after `chat`), checked so a typo is reported before any agent starts. */
export function parseChatArgs(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv = process.env): ChatCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      strict: true,
      options: {
        agent: { type: "string", short: "a" },
        model: { type: "string", short: "m" },
        effort: { type: "string", short: "e" },
        mode: { type: "string" },
        resume: { type: "string", short: "r" },
        prompt: { type: "string", short: "p" },
        server: { type: "string" },
        token: { type: "string" },
        fingerprint: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    return { kind: "error", message: (error as Error).message };
  }
  const { values, positionals } = parsed;
  if (values.help) return { kind: "help" };
  if (positionals.length > 1) {
    return { kind: "error", message: `one folder at a time (got ${positionals.join(", ")}); quote a prompt with -p` };
  }
  const options: ChatOptions = { cwd };

  if (values.agent !== undefined) {
    const agent = values.agent.toLowerCase();
    if (!isProvider(agent)) return { kind: "error", message: `no agent "${values.agent}"; pick one of ${PROVIDER_IDS.join(", ")}` };
    options.provider = agent;
  }
  if (values.model !== undefined && values.model.trim()) options.model = values.model.trim();
  if (values.effort !== undefined) {
    if (!isEffort(values.effort)) return { kind: "error", message: `no effort "${values.effort}"; pick one of ${EFFORTS.join(", ")}` };
    options.effort = values.effort;
  }
  if (values.mode !== undefined) {
    const mode = parseChatMode(values.mode);
    if (!mode) {
      return { kind: "error", message: `no mode "${values.mode}"; pick one of ${MODE_OPTIONS.map((mode) => mode.command).join(", ")}` };
    }
    options.mode = mode;
  }
  if (values.resume !== undefined && values.resume.trim()) options.resume = values.resume.trim();
  if (values.prompt !== undefined && values.prompt.trim()) options.prompt = values.prompt;
  if (options.resume !== undefined && options.provider === undefined) {
    return { kind: "error", message: "--resume needs --agent: session ids belong to one agent" };
  }

  if (values.server !== undefined) {
    const link = parseConnectLink(values.server);
    const token = values.token ?? link?.token ?? env["KLEIN_TOKEN"];
    const fingerprint = values.fingerprint ?? link?.fingerprint;
    options.server = {
      url: link?.url ?? values.server,
      ...(token ? { token } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(link?.name ? { name: link.name } : {}),
    };
  } else if (values.token !== undefined || values.fingerprint !== undefined) {
    return { kind: "error", message: "--token and --fingerprint go with --server" };
  }

  const folder = positionals[0];
  if (options.server !== undefined) {
    // The folder is on the server: it can't be checked here, nor can "." mean anything there.
    if (folder === undefined) return { kind: "error", message: "name the folder on the server: klein chat --server … <folder>" };
    options.cwd = folder;
    return { kind: "chat", options };
  }
  if (folder !== undefined) {
    const path = folder === "~" || folder.startsWith("~/") ? join(homedir(), folder.slice(1)) : resolve(cwd, folder);
    let isDirectory: boolean;
    try {
      isDirectory = statSync(path).isDirectory();
    } catch {
      return { kind: "error", message: `no such folder: ${folder}` };
    }
    if (!isDirectory) return { kind: "error", message: `${folder} is not a folder` };
    options.cwd = path;
  }
  return { kind: "chat", options };
}
