import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { emitKeypressEvents } from "node:readline";
import { createAgent, detectProviders, resumeSession } from "@klein-kit/core";
import type { ProviderId } from "@klein-kit/core";
import type { WebSocketInit, WebSocketLike } from "@klein-kit/client";
import { holdClaudeModes } from "../main/claude-modes.js";
import { DEFAULT_SETTINGS, PROVIDER_LABELS } from "../shared/ipc.js";
import { CHAT_USAGE, parseChatArgs } from "./args.js";
import type { ChatOptions } from "./args.js";
import { ChatController } from "./controller.js";
import type { ChatBackend, ChatSettings, Entry } from "./controller.js";
import { kleinDataDir, readDesktopDefaults } from "./defaults.js";
import { plainEntry, shortHome } from "./entries.js";
import { createStyle } from "./style.js";
import type { Key } from "./ui.js";

function fail(message: string): never {
  process.stderr.write(`klein: ${message}\n`);
  process.exit(1);
}

const local: ChatBackend = {
  label: "this computer",
  remote: false,
  permissionModes: undefined,
  detect: () => detectProviders(),
  createAgent: async (options) => {
    if (options.provider === "claude") await holdClaudeModes();
    return createAgent(options);
  },
  resumeSession: async (options) => {
    if (options.provider === "claude") await holdClaudeModes();
    return resumeSession(options);
  },
  close: async () => undefined,
};

async function remote(server: NonNullable<ChatOptions["server"]>): Promise<ChatBackend> {
  const [{ default: WebSocket }, { connect, normalizeServerUrl }] = await Promise.all([
    import("ws"),
    import("@klein-kit/client"),
  ]);
  const url = normalizeServerUrl(server.url);
  if (server.token === undefined) fail("the server's token is missing: pass --token, set KLEIN_TOKEN, or use the klein://connect link");
  // A two-parameter factory carries the token as a header, and lets the client pin the certificate.
  const webSocket = (address: string, init: WebSocketInit): WebSocketLike =>
    new WebSocket(address, init.protocols, init as ConstructorParameters<typeof WebSocket>[2]) as unknown as WebSocketLike;
  const client = await connect(url, {
    token: server.token,
    webSocket,
    ...(server.fingerprint !== undefined ? { fingerprint: server.fingerprint } : {}),
  });
  return {
    label: server.name ?? new URL(url).hostname,
    remote: true,
    get permissionModes() {
      return client.permissionModes;
    },
    detect: () => client.detect(),
    createAgent: (options) => client.createAgent(options),
    resumeSession: (options) => client.resumeSession(options),
    close: () => client.close(),
  };
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function gitBranch(cwd: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["-C", cwd, "branch", "--show-current"], { timeout: 2_000 }, (error, stdout) => {
      resolve(error ? undefined : stdout.trim() || undefined);
    });
  });
}

/** `klein chat …`: `args` are what follows `chat`. */
export async function runChat(args: readonly string[]): Promise<void> {
  const command = parseChatArgs(args, process.cwd());
  if (command.kind === "help") {
    process.stdout.write(CHAT_USAGE);
    return;
  }
  if (command.kind === "error") fail(`${command.message}\nRun \`klein chat --help\` for usage.`);
  const { options } = command;

  // A terminal on both ends chats; anything else sends one message and prints the reply.
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  let first = options.prompt;
  if (process.stdin.isTTY !== true) {
    const piped = (await readStdin()).trim();
    if (piped) first = first !== undefined ? `${first}\n\n${piped}` : piped;
  }
  if (!interactive && first === undefined) fail("nothing to send: pass -p \"…\" or pipe the prompt in");

  let backend: ChatBackend;
  try {
    backend = options.server !== undefined ? await remote(options.server) : local;
  } catch (error) {
    fail(`couldn't reach the server: ${(error as Error).message}`);
  }

  const defaults = options.server === undefined ? readDesktopDefaults(options.cwd) : {};
  let provider: ProviderId | undefined = options.provider ?? defaults.provider;
  if (provider === undefined) {
    const statuses = await backend.detect().catch(() => []);
    provider =
      statuses.find((status) => status.installed && status.authenticated !== false)?.provider ??
      statuses.find((status) => status.installed)?.provider;
    if (provider === undefined) fail(`no coding agent is installed on ${backend.label}. Klein drives ${Object.values(PROVIDER_LABELS).join(", ")}.`);
  }
  // The desktop's model is the agent's it was picked for.
  const remembered = options.model === undefined && provider === defaults.provider ? defaults.model : undefined;
  const model = options.model ?? remembered;
  const effort = options.effort ?? defaults.effort;
  const settings: ChatSettings = {
    cwd: options.cwd,
    provider,
    mode: options.mode ?? defaults.mode ?? DEFAULT_SETTINGS.defaultMode,
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
  };

  const home = homedir();
  const where = backend.remote ? `${options.cwd} on ${backend.label}` : shortHome(options.cwd, home);
  const base = backend.remote ? { cwd: options.cwd } : { cwd: options.cwd, home };
  const style = createStyle(process.stdout.isTTY === true && !process.env["NO_COLOR"]);
  let controller = new ChatController(backend, settings, interactive);

  /** Start the session; a model remembered from the desktop that's gone gives way to the agent's default. */
  const open = async (): Promise<void> => {
    try {
      await controller.open(options.resume);
    } catch (error) {
      if (remembered === undefined) throw error;
      const { model: _model, ...rest } = settings;
      controller = new ChatController(backend, rest, interactive);
      await controller.open(options.resume);
    }
  };

  if (!interactive) {
    // One message; stream raw text deltas straight to stdout (0ms TTFT) and
    // print tools/notices/summaries on stderr.
    try {
      await open();
    } catch (error) {
      await backend.close().catch(() => undefined);
      fail((error as Error).message);
    }
    let printed = 0;
    let replied = false;
    const draw = { width: process.stderr.columns || 100, style: createStyle(process.stderr.isTTY === true && !process.env["NO_COLOR"]), base };
    controller.subscribeTextDelta((chunk) => {
      process.stdout.write(chunk);
      replied = !chunk.endsWith("\n");
    });
    const flush = (): void => {
      const { entries } = controller.snapshot();
      for (; printed < entries.length; printed += 1) {
        const entry: Entry = entries[printed]!;
        if (entry.kind === "user" || entry.kind === "banner" || entry.kind === "markdown") continue;
        if (replied) {
          process.stdout.write("\n");
          replied = false;
        }
        process.stderr.write(`${plainEntry(entry, draw)}\n`);
      }
    };
    controller.subscribe(flush);
    let stopping = false;
    process.on("SIGINT", () => {
      if (stopping) process.exit(130);
      stopping = true;
      controller.stop();
    });
    controller.send(first!);
    await controller.whenIdle();
    flush();
    if (replied) process.stdout.write("\n");
    const outcome = controller.lastOutcome;
    await controller.close();
    process.exit(outcome === "completed" ? 0 : outcome === "interrupted" ? 130 : 1);
  }

  // Lazy-load interactive UI modules in parallel with opening the agent session
  // so React/Ink startup overlaps provider boot instead of adding to TTFT.
  const uiImports = Promise.all([
    import("react"),
    import("ink"),
    import("./ui.js"),
    import("./highlight.js"),
    import("./history.js"),
    import("../main/finder.js"),
  ]);

  try {
    await open();
  } catch (error) {
    await backend.close().catch(() => undefined);
    fail((error as Error).message);
  }

  // Post the banner before dispatching `-p` so the banner stays above the first
  // user prompt while LLM prefill still begins immediately (without waiting for
  // modelKnown() or React/Ink mount).
  controller.banner(where);
  if (first !== undefined) controller.send(first);

  const [{ createElement }, { render }, { ChatUi }, { loadHighlighter }, { PromptHistory }, { findCommands, findFiles }] =
    await uiImports;
  void loadHighlighter();
  const history = new PromptHistory(join(kleinDataDir(), "chat-history.json"));

  // Keys come from stdin as Node reads them (escape sequences, bracketed paste), not through Ink.
  const stdin = process.stdin;
  emitKeypressEvents(stdin, { escapeCodeTimeout: 50 } as never);
  stdin.setRawMode(true);
  stdin.resume();
  process.stdout.write("\x1b[?2004h");
  const keyListeners = new Set<(text: string | undefined, key: Key) => void>();
  stdin.on("keypress", (text: string | undefined, key: Key | undefined) => {
    for (const listener of keyListeners) listener(text, key ?? { sequence: text ?? "" });
  });

  let quitting = false;
  let instance: ReturnType<typeof render> | undefined;
  const quit = async (code = 0): Promise<void> => {
    if (quitting) return;
    quitting = true;
    const live = controller.snapshot().live;
    instance?.unmount();
    process.stdout.write("\x1b[?2004l");
    stdin.setRawMode(false);
    if (live.nativeSessionId !== undefined) {
      process.stdout.write(
        style.gray(`Go on with this chat: klein chat -a ${live.settings.provider} -r ${live.nativeSessionId}${backend.remote ? " --server …" : ""}\n`),
      );
    }
    await controller.close();
    process.exit(code);
  };

  instance = render(
    createElement(ChatUi, {
      controller,
      style,
      base,
      history,
      where,
      branch: () => (backend.remote ? Promise.resolve(undefined) : gitBranch(options.cwd)),
      ...(backend.remote
        ? {}
        : {
            findFiles: (query: string) => findFiles(options.cwd, query, 40),
            findCommands: () => findCommands(options.cwd),
          }),
      onKeys: (listener) => {
        keyListeners.add(listener);
        return () => keyListeners.delete(listener);
      },
      clearScreen: () => {
        instance?.clear();
        process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
      },
      quit: (code?: number) => void quit(code),
    }),
    { exitOnCtrlC: false, patchConsole: true, stdin },
  );
  process.on("SIGTERM", () => void quit(143));
  process.on("SIGHUP", () => void quit(129));
}
