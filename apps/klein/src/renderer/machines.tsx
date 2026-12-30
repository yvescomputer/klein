import { lazy, Suspense, useEffect, useState, type ComponentProps } from "react";
import { Laptop, SquareTerminal } from "./icons/index.js";
import { Button, Row } from "./controls.js";
import { CrashNotice, ErrorBoundary } from "./error-boundary.js";
import { cleanMessage, machineLabel, machineLine, useMachines, type MachineLocation } from "./machine-status.js";
import { PairedAccessRows, RecentSessions, usePairedAccess } from "./remote-settings.js";
import { ConnectionsSection, remoteAccessHint } from "./servers.js";

const RemoteScreen = lazy(() => import("./remote-screen.js"));
const MachineTerminal = lazy(() => import("./machine-terminal.js"));

type Open = { kind: "terminal" | "screen"; id: string };

/** Settings → Machines: this computer and what paired devices may do here, then the computers paired with it. */
export function MachinesSection({ initial, close, revealSetup, ...servers }: {
  initial: MachineLocation;
  close: () => void;
} & Omit<ComponentProps<typeof ConnectionsSection>, "views" | "notes" | "onScreen" | "onTerminal">) {
  const data = useMachines();
  const access = usePairedAccess();
  const [open, setOpen] = useState<Open | undefined>(initial.handoff && initial.id !== undefined ? { kind: "screen", id: initial.id } : undefined);
  /** Why a computer's screen or terminal can't be opened, on its row. */
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    void window.klein.machines.call("refresh", {}).catch((reason: unknown) => setError(cleanMessage(reason)));
  }, []);

  const local = data?.machines.find((machine) => machine.connection.kind === "local");
  const note = (id: string, text: string) => setNotes((all) => ({ ...all, [id]: text }));
  const start = (kind: Open["kind"], id: string) => {
    const view = data?.machines.find((machine) => machine.connection.id === id);
    const label = view ? machineLabel(view) : "That computer";
    note(id, "");
    if (kind === "terminal") {
      if (view?.health && !view.health.compute && id !== "local") note(id, `${label} allows chats only. Allow more there, in Klein: Settings → Machines.`);
      else setOpen({ kind, id });
      return;
    }
    void window.klein.remote.computers().then((screens) => {
      const screen = screens.find((entry) => entry.id === id);
      if (screen?.available) setOpen({ kind, id });
      else note(id, screen?.message ?? `${label} doesn’t offer its screen. Allow it there, in Klein: Settings → Machines.`);
    }).catch((reason: unknown) => note(id, cleanMessage(reason)));
  };

  if (open) {
    const machine = data?.machines.find((entry) => entry.connection.id === open.id);
    const label = machine ? machineLabel(machine) : servers.connections.find((entry) => entry.id === open.id)?.label ?? "Computer";
    const done = () => setOpen(undefined);
    return (
      <section className="mc-panel" aria-label="Machines">
        <Suspense fallback={<p role="status">Opening…</p>}>
          {open.kind === "terminal" ? <MachineTerminal connectionId={open.id} label={label} close={done} /> : (
            // It shows what another computer sends: whatever that is, Klein's window stays.
            <ErrorBoundary fallback={(reason) => (
              <CrashNotice title="Klein couldn’t show this screen." error={reason} retryLabel="Close" onRetry={done} />
            )}>
              <RemoteScreen
                computer={open.id}
                label={label}
                close={() => {
                  done();
                  // The step is over: back to the chat that asked.
                  if (initial.handoff) close();
                }}
                {...(initial.handoff && open.id === initial.id && { handoff: initial.handoff })}
              />
            </ErrorBoundary>
          )}
        </Suspense>
      </section>
    );
  }
  const { mobile, onOpenMobile } = servers;
  return (
    <section className="mc-panel" aria-label="Machines">
      <div className="settings-section">
        <div className="server-list">
          <div className="server-row">
            <Laptop size={16} aria-hidden="true" />
            <span className="server-text">
              <span className="server-label">This computer</span>
              <span className="server-meta">{local ? machineLine(local) : "Checking…"}</span>
            </span>
            <Button size="sm" onClick={() => start("terminal", "local")}><SquareTerminal size={14} />Open terminal</Button>
          </div>
        </div>
        <div className="settings-group">
          <Row title="Remote Access" hint={remoteAccessHint(mobile)}>
            {(label) => (
              <Button aria-describedby={label["aria-describedby"]} onClick={onOpenMobile}>
                {mobile.running || mobile.waiting !== undefined ? "Manage access…" : "Pair a device…"}
              </Button>
            )}
          </Row>
          <PairedAccessRows access={access} />
        </div>
        <RecentSessions log={access.overview?.log ?? []} />
        {(error || data?.warning) && <p className="mc-error" role="alert">{error || data?.warning}</p>}
      </div>
      <ConnectionsSection
        {...servers}
        revealSetup={revealSetup}
        views={data?.machines ?? []}
        notes={notes}
        onTerminal={(id) => start("terminal", id)}
        onScreen={(id) => start("screen", id)}
      />
    </section>
  );
}
