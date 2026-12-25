import { randomUUID } from "node:crypto";
import type { KleinClient } from "@klein-kit/client";
import type { MachineTerminals, TerminalOps } from "@klein-kit/server";
import { LOCAL_CONNECTION_ID, type DirTarget } from "../shared/ipc.js";
import type { MachineCalls } from "../shared/machines.js";
import type { Machines } from "./machines.js";

type Handlers = { [K in keyof MachineCalls]: (params: MachineCalls[K]["params"]) => Promise<MachineCalls[K]["result"]> };

type ResolveFolder = (target: DirTarget) => Promise<string>;

/** Pin each handle to the exact client that opened it. Never retry keyboard
 * input on reconnect or route it using the currently selected computer. */
function terminalHandlers(machines: Machines, dirFor: ResolveFolder): Pick<Handlers, keyof TerminalOps> {
  const owner = { closed: false };
  const shells = new Map<string, { id: string; local: MachineTerminals; remote?: KleinClient; timer: NodeJS.Timeout }>();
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
        const { connectionId, projectId } = request;
        const project = projectId ? machines.options.store.project(projectId) : undefined;
        if (projectId && (!project || (project.connectionId ?? LOCAL_CONNECTION_ID) !== connectionId)) {
          throw new Error("Choose a project on this computer.");
        }
        cwd = project?.path;
        if (connectionId !== LOCAL_CONNECTION_ID) {
          remote = await machines.client(connectionId);
          if (!remote.serverCapabilities.has("terminal")) {
            throw new Error("Update Klein on the paired computer to use the terminal.");
          }
        }
      }
      const params = { cols, rows, ...(cwd !== undefined && { cwd }) };
      const session = remote
        ? await remote.request("terminal.open", params, { wait: false })
        : await local.open(owner, params);
      const handle = randomUUID();
      // If the window goes away mid-request the host also reaps the PTY.
      const timer = setTimeout(() => forget(handle), 60_000).unref();
      shells.set(handle, { id: session.id, local, ...(remote && { remote }), timer });
      return { ...session, id: handle };
    },
    "terminal.read": async ({ id: handle }) => {
      const { id, local, remote, timer } = get(handle);
      timer.refresh();
      const result = await (remote ? remote.request("terminal.read", { id }, { wait: false }) : local.read(owner, { id }));
      if (result.exitCode !== undefined) forget(handle);
      return result;
    },
    "terminal.write": async ({ id: handle, data }) => {
      const { id, local, remote } = get(handle);
      return remote ? remote.request("terminal.write", { id, data }, { wait: false }) : local.write(owner, { id, data });
    },
    "terminal.resize": async ({ id: handle, cols, rows }) => {
      const { id, local, remote } = get(handle);
      const params = { id, cols, rows };
      return remote ? remote.request("terminal.resize", params, { wait: false }) : local.resize(owner, params);
    },
    "terminal.close": async ({ id: handle }) => {
      const session = forget(handle);
      if (!session) return {};
      const { id, local, remote } = session;
      return remote ? remote.request("terminal.close", { id }, { wait: false }) : local.close(owner, { id });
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
    preview: async (params) => machines.preview(params),
    configure: (params) => machines.configure(params),
    wake: ({ connectionId }) => machines.wake(connectionId),
    inspect: (params) => machines.inspect(params),
    files: (params) => machines.files(params),
    file: (params) => machines.previewFile(params),
    run: (params) => machines.run(params),
    job: (params) => machines.job(params),
    review: ({ id }) => machines.review(id),
    apply: (params) => machines.apply(params),
    discard: ({ id, connectionId }) => machines.discard(id, connectionId),
  };
  return <K extends keyof MachineCalls>(_: unknown, action: K, params: MachineCalls[K]["params"]) => {
    if (!Object.hasOwn(handlers, action)) throw new Error("Unknown Machines action.");
    return handlers[action](params);
  };
}
