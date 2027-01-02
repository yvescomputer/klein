import { randomUUID } from "node:crypto";
import type { KleinClient, RemoteTerminal } from "@klein-kit/client";
import type { TerminalOps, WorkspaceReview } from "@klein-kit/server";
import { LOCAL_CONNECTION_ID, type DirTarget, type FileDiff } from "../shared/ipc.js";
import type { MachineCalls } from "../shared/machines.js";
import { parseUnifiedDiff } from "./git.js";
import type { Machines } from "./machines.js";

/** The files as the Changes panel lists them. The patch is cut at a size, so the last ones may only have a name. */
export function reviewRows({ patch, files, truncated }: WorkspaceReview): FileDiff[] {
  const rows = parseUnifiedDiff(patch);
  const last = rows.at(-1);
  if (truncated && last) last.truncated = true;
  const shown = new Set(rows.map((row) => row.path));
  return [
    ...rows,
    ...files.filter((path) => !shown.has(path)).map((path): FileDiff => ({ path, status: "modified", additions: 0, deletions: 0, patch: "", truncated: true })),
  ];
}

type Handlers = { [K in keyof MachineCalls]: (params: MachineCalls[K]["params"]) => Promise<MachineCalls[K]["result"]> };

type ResolveFolder = (target: DirTarget) => Promise<string>;

/** Pin each handle to the exact shell it was opened for. Never retry keyboard
 * input on reconnect or route it using the currently selected computer. */
function terminalHandlers(machines: Machines, dirFor: ResolveFolder): Pick<Handlers, keyof TerminalOps> {
  const owner = { closed: false };
  const shells = new Map<string, { shell: Pick<RemoteTerminal, "read" | "write" | "resize" | "close">; timer: NodeJS.Timeout }>();
  function get(handle: string) {
    const session = shells.get(handle);
    if (!session) throw new Error("Terminal closed.");
    return session;
  }
  function forget(handle: string) {
    const session = shells.get(handle);
    if (!session) return;
    clearTimeout(session.timer);
    shells.delete(handle);
    return session;
  }
  return {
    "terminal.open": async (request) => {
      const { cols, rows } = request;
      let local = machines.local.terminals;
      let remote: KleinClient | undefined;
      let cwd: string | undefined;
      if ("target" in request) {
        local = machines.panelTerminals;
        cwd = await dirFor(request.target);
      } else {
        const { connectionId, chatId } = request;
        if (chatId !== undefined) {
          const chat = machines.options.store.chat(chatId);
          if (chat?.connectionId !== connectionId) throw new Error("That chat no longer runs on this computer.");
          machines.assertChat(chat);
          cwd = machines.source(chat.projectId, chatId).cwd;
        }
        if (connectionId !== LOCAL_CONNECTION_ID) {
          remote = await machines.client(connectionId);
          if (!remote.serverCapabilities.has("terminal")) {
            throw new Error("Update Klein on the paired computer to use the terminal.");
          }
        }
      }
      const params = { cols, rows, ...(cwd !== undefined && { cwd }) };
      let shell: RemoteTerminal;
      if (remote) shell = await remote.openTerminal(params);
      else {
        const opened = await local.open(owner, params);
        const { id } = opened;
        shell = {
          ...opened,
          read: () => local.read(owner, { id }),
          write: async (data) => { await local.write(owner, { id, data }); },
          resize: async (size) => { await local.resize(owner, { id, ...size }); },
          close: async () => { await local.close(owner, { id }); },
        };
      }
      const handle = randomUUID();
      // If the window goes away mid-request the host also reaps the PTY.
      const timer = setTimeout(() => forget(handle), 60_000).unref();
      shells.set(handle, { shell, timer });
      return { id: handle, shell: shell.shell, cwd: shell.cwd };
    },
    "terminal.read": async ({ id: handle }) => {
      const { shell, timer } = get(handle);
      timer.refresh();
      const result = await shell.read();
      if (result.exitCode !== undefined) forget(handle);
      return result;
    },
    "terminal.write": async ({ id: handle, data }) => {
      await get(handle).shell.write(data);
      return {};
    },
    "terminal.resize": async ({ id: handle, cols, rows }) => {
      await get(handle).shell.resize({ cols, rows });
      return {};
    },
    "terminal.close": async ({ id: handle }) => {
      await forget(handle)?.shell.close();
      return {};
    },
  };
}

export function machineHandlers(
  machines: Machines,
  extra: Pick<Handlers, "move" | "artifact" | "download">,
  dirFor: ResolveFolder,
) {
  const handlers: Handlers = {
    ...extra,
    ...terminalHandlers(machines, dirFor),
    snapshot: async () => machines.snapshot(),
    refresh: () => machines.refresh(true),
    preview: async ({ chatId }) => machines.preview(chatId),
    secrets: ({ id, send }) => machines.answerSecrets(id, send),
    "forget-secrets": ({ projectId }) => machines.configure({ secrets: { ...machines.settings.secrets, [projectId]: {} } }),
    files: (params) => machines.files(params),
    file: (params) => machines.previewFile(params),
    job: (params) => machines.job(params),
    review: async ({ id }) => {
      const review = await machines.review(id);
      return { ...review, rows: reviewRows(review) };
    },
    apply: (params) => machines.apply(params),
    discard: ({ id, connectionId }) => machines.discard(id, connectionId),
  };
  return <K extends keyof MachineCalls>(_: unknown, action: K, params: MachineCalls[K]["params"]) => {
    if (!Object.hasOwn(handlers, action)) throw new Error("Unknown computers action.");
    return handlers[action](params);
  };
}
