import { useEffect, useState } from "react";
import { Laptop, Server } from "./icons/index.js";
import type { ChatSummary } from "../shared/ipc.js";
import type { MachineCalls, MachineMove } from "../shared/machines.js";
import { Button, Checkbox } from "./controls.js";
import { Dialog, DialogHeader } from "./dialog.js";
import { MOVE_CHAT_EVENT, REMOTE_JOB_EVENT, cleanMessage, machineLabel, machineLine, useMachines } from "./machine-status.js";
import { RemoteJobDialog } from "./remote-job.js";

/** Continue a chat on another computer, or start a copy of it there. Only ever because the user asked. */
function MoveChatDialog({ chat, onClose }: { chat: Pick<ChatSummary, "id" | "title" | "connectionId" | "execution">; onClose: () => void }) {
  const data = useMachines();
  const [routes, setRoutes] = useState<MachineCalls["preview"]["result"]>();
  const [resume, setResume] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A computer that comes back or fills up changes what is possible.
  const states = data?.machines.map(({ connection, health }) => `${connection.id}:${connection.status}:${health?.blocked}:${health?.compute}`).join() ?? "";
  useEffect(() => {
    let live = true;
    void window.klein.machines.call("preview", { chatId: chat.id }).then(
      (next) => { if (live) setRoutes(next); },
      (reason: unknown) => { if (live) setError(cleanMessage(reason)); },
    );
    return () => { live = false; };
  }, [chat.id, states]);

  const pending = data?.pending.find((entry) => entry.chatId === chat.id);
  const machine = (id: string) => data?.machines.find((entry) => entry.connection.id === id);
  const offline = data !== undefined && machine(chat.connectionId)?.connection.status !== "connected";
  const kept = offline ? data?.workspaces.find((entry) => entry.origin === "local" && entry.id === chat.execution?.id) : undefined;
  const act = (connectionId: string, action: MachineMove["action"]) => {
    setBusy(true);
    setError("");
    void window.klein.machines.call("move", { chatId: chat.id, connectionId, action, resume: action !== "recover" && resume })
      .then((outcome) => { if (outcome.result) onClose(); }, (reason: unknown) => setError(cleanMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog aria-labelledby="move-chat-title" className="move-chat" onClose={onClose}>
      <DialogHeader id="move-chat-title" onClose={onClose}>Move “{chat.title}”</DialogHeader>
      <div className="mc-content">
        {!data ? <p role="status">Loading…</p> : pending ? <>
          <p role="status">{pending.error ?? `Moves to ${machine(pending.connectionId)?.connection.label || "the other computer"} when this turn and its subthreads are done. Keep Klein open until then.`}</p>
          <Button disabled={busy} onClick={() => act(pending.connectionId, "cancel")}>Cancel move</Button>
        </> : offline ? <>
          <p>The computer this chat runs on is offline and may still be working. Connect to it again for its latest changes.</p>
          {kept && <>
            <p>Or go on here with a copy of the chat, using {kept.checkpoint ? `the files saved ${new Date(kept.checkpoint.savedAt).toLocaleString()}` : "the files as they were when it began"}.</p>
            <Button disabled={busy} onClick={() => act("local", "recover")}>Continue in a copy here</Button>
          </>}
        </> : <>
          <p>The history, checklist and files go along, uncommitted work included. A copy leaves this chat where it is.</p>
          <div className="server-list" role="list">
            {routes?.map((route) => {
              const view = machine(route.id);
              if (!view) return null;
              const name = machineLabel(view);
              return (
                <div className="server-row" key={route.id} role="listitem">
                  {view.connection.kind === "local" ? <Laptop size={16} aria-hidden="true" /> : <Server size={16} aria-hidden="true" />}
                  <span className="server-text">
                    <span className="server-label">{name}</span>
                    <span className="server-meta">{route.blocked ?? machineLine(view)}</span>
                  </span>
                  <Button size="sm" aria-label={`Copy to ${name}`} disabled={busy || !!route.blocked} onClick={() => act(route.id, "fork")}>Copy</Button>
                  <Button size="sm" variant="primary" aria-label={`Move to ${name}`} disabled={busy || !!route.blocked} onClick={() => act(route.id, "after")}>Move</Button>
                </div>
              );
            })}
          </div>
          <label className="mc-check">
            <Checkbox checked={resume} onChange={(event) => setResume(event.target.checked)} />
            Ask the agent to go on working right away
          </label>
        </>}
        {busy && <p role="status">Working…</p>}
        {error && <p className="mc-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

/** The two dialogs about other computers, opened from wherever a chat mentions them. */
export function RemoteDialogs({ chat }: { chat: (id: string) => ChatSummary | undefined }) {
  const [open, setOpen] = useState<{ kind: "move" | "job"; id: string } | null>(null);
  useEffect(() => {
    const move = (event: Event) => setOpen({ kind: "move", id: (event as CustomEvent<string>).detail });
    const job = (event: Event) => setOpen({ kind: "job", id: (event as CustomEvent<string>).detail });
    window.addEventListener(MOVE_CHAT_EVENT, move);
    window.addEventListener(REMOTE_JOB_EVENT, job);
    return () => {
      window.removeEventListener(MOVE_CHAT_EVENT, move);
      window.removeEventListener(REMOTE_JOB_EVENT, job);
    };
  }, []);
  const close = () => setOpen(null);
  if (open?.kind === "job") return <RemoteJobDialog key={open.id} id={open.id} onClose={close} />;
  const moving = open ? chat(open.id) : undefined;
  return moving ? <MoveChatDialog key={moving.id} chat={moving} onClose={close} /> : null;
}
