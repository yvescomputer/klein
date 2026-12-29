// What paired devices may do on this computer (Settings → Machines, and the
// pairing dialog), and who has its screen open.
import { CircleStop, Monitor } from "./icons/index.js";
import { useCallback, useEffect, useState } from "react";
import type { ComputerOverview } from "../shared/ipc.js";
import { ACCESS_LEVELS, accessLevel, type AccessLevel, type PairedAccess } from "../shared/machines.js";
import type { RemoteController, RemoteControlOverview, RemoteControlState, RemoteLogEntry } from "../shared/remote.js";
import { Button, Disclosure, Row } from "./controls.js";
import { Facts } from "./facts.js";
import { cleanMessage } from "./machine-status.js";
import { Select } from "./select.js";

/** "Ada's iPhone is controlling this computer" */
export function accessLine({ device, through, agentDesktop, viewOnly }: RemoteController): string {
  const what = agentDesktop ? "an agent’s desktop" : through ?? "this computer";
  return `${device} is ${viewOnly ? "watching" : "controlling"} ${what}`;
}

/** Whoever has a screen open from here is named for as long as they do, with a way to end it. */
export function RemoteAccess({ state }: { state: RemoteControlState | undefined }) {
  if (!state?.controllers.length) return null;
  return (
    <section className="computer-incoming" aria-label="Remote control">
      {state.controllers.map((controller) => (
        <div className="computer-suspended" key={controller.id}>
          <Monitor size={14} />
          <span role="status">{accessLine(controller)}</span>
          <Button size="sm" onClick={() => void window.klein.remote.stop(controller.id)}>
            <CircleStop size={12} /> Stop
          </Button>
        </div>
      ))}
    </section>
  );
}

const when = (entry: RemoteLogEntry) => {
  const start = new Date(entry.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  if (entry.endedAt === undefined) return start;
  const minutes = Math.round((entry.endedAt - entry.at) / 60_000);
  return `${start} · ${minutes < 1 ? "under a minute" : `${minutes} min`}`;
};

const LEVELS: Record<AccessLevel, { label: string; hint: string }> = {
  chat: { label: "Chat", hint: "Read, start and answer chats here. The agents in them can still work on this computer." },
  work: { label: "Chat and work", hint: "Also open a terminal, run commands as you, and read and change your files." },
  screen: { label: "Chat, work and use the screen", hint: "Also see this screen, type, click and unlock it. Agents on paired computers still ask here first." },
};

/** A mix set before there was one choice, in words. It stays until another choice is made. */
function earlier({ work, screen, agents }: PairedAccess): string {
  return "Set before: chat" + [
    work && ", work", screen && ", see and control the screen", agents && ", agents may ask to use apps here",
  ].filter(Boolean).join("") + ".";
}

export function usePairedAccess() {
  const [overview, setOverview] = useState<RemoteControlOverview>();
  const [mac, setMac] = useState<ComputerOverview["support"]["macos"]>();
  const [error, setError] = useState("");
  const load = useCallback((work: Promise<RemoteControlOverview> = window.klein.remote.overview()) => {
    setError("");
    return work.then(async (next) => {
      setOverview(next);
      if (next.screen.platform === "macos") setMac((await window.klein.computerOverview()).support.macos);
    }).catch((reason: unknown) => setError(cleanMessage(reason)));
  }, []);
  useEffect(() => {
    void load();
    return window.klein.remote.onEvent((event) => { if (event.type === "state") void load(); });
  }, [load]);
  return { overview, mac, error, load };
}

/** The one choice about paired devices. Main asks before it gives them more. */
export function PairedAccessRows({ access }: { access: ReturnType<typeof usePairedAccess> }) {
  const { overview, mac, error, load } = access;
  const [asking, setAsking] = useState(false);
  if (!overview) return error ? <p className="mc-error" role="alert">{error}</p> : null;
  const { screen } = overview;
  const level = accessLevel(overview.access);
  // Permission is something to fix here; anything else means the screen can't be shown at all.
  const possible = screen.available || screen.unavailable === "permission" || screen.unavailable === "no-screen" || level === "screen";
  const options = (Object.keys(ACCESS_LEVELS) as AccessLevel[])
    .filter((entry) => entry !== "screen" || possible)
    .map((entry): { value: AccessLevel | "earlier"; label: string } => ({ value: entry, label: LEVELS[entry].label }));
  return (
    <>
      <Row title="Paired devices may" hint={level ? LEVELS[level].hint : earlier(overview.access)}>
        {(label) => (
          <Select<AccessLevel | "earlier">
            {...label}
            options={level ? options : [{ value: "earlier", label: "As set before" }, ...options]}
            value={level ?? "earlier"}
            onChange={(next) => {
              if (next === "earlier" || next === level || asking) return;
              setAsking(true);
              void load(window.klein.remote.setAccess(next)).finally(() => setAsking(false));
            }}
          />
        )}
      </Row>
      {!possible && screen.message && <p className="settings-note">This screen can’t be shared. {screen.message}</p>}
      {overview.access.screen && mac && (["screenRecording", "accessibility"] as const).filter((permission) => !mac[permission]).map((permission) => (
        <Row
          key={permission}
          title={permission === "screenRecording" ? "Screen Recording" : "Accessibility"}
          hint={permission === "screenRecording" ? "Needed to share this screen." : "Needed for typing and clicking."}
        >
          {(label) => <Button aria-describedby={label["aria-describedby"]} onClick={() => void load(window.klein.remote.requestPermissions())}>Allow…</Button>}
        </Row>
      ))}
      {overview.access.screen && mac && !(mac.screenRecording && mac.accessibility) && (
        <Row title="Permissions" hint="Look for Klein Computer in System Settings → Privacy & Security.">
          {() => <Button onClick={() => void load()}>Check again</Button>}
        </Row>
      )}
      {error && <p className="mc-error" role="alert">{error}</p>}
    </>
  );
}

export function RecentSessions({ log }: { log: readonly RemoteLogEntry[] }) {
  if (log.length === 0) return null;
  return (
    <Disclosure title="Who used this screen" hint={<Facts text={`Last ${when(log[0]!)}`} />}>
      {log.map((entry) => (
        <div className="mc-row" key={entry.at}>
          <span className="mc-grow">{entry.device}{entry.viewOnly ? " watched" : " controlled"} {entry.screen}</span>
          <small><Facts text={`${when(entry)}${entry.address ? ` · ${entry.address}` : ""}`} /></small>
        </div>
      ))}
    </Disclosure>
  );
}
