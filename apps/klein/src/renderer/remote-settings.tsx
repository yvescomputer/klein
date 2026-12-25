// Remote control in Klein's window: this computer's setting, who is in, and
// the way to a paired computer's screen (Settings → Machines → Screen).
import { Check, CircleStop, Monitor } from "./icons/index.js";
import { useCallback, useEffect, useState } from "react";
import type { ComputerOverview } from "../shared/ipc.js";
import type { RemoteComputer, RemoteController, RemoteControlOverview, RemoteControlState, RemoteLogEntry } from "../shared/remote.js";
import { Button, Disclosure, Row, Toggle } from "./controls.js";
import { Facts } from "./facts.js";
import { useLiveUiShield } from "./live-ui-shield.js";
import { cleanMessage } from "./machine-status.js";
import { ConfirmDialog } from "./menu.js";

/** "Ada's iPhone is controlling this computer" */
export function accessLine({ device, through, agentDesktop, viewOnly }: RemoteController): string {
  const what = agentDesktop ? "an agent’s desktop" : through ?? "this computer";
  return `${device} is ${viewOnly ? "watching" : "controlling"} ${what}`;
}

/** Whoever has a screen open from here is named for as long as they do, with a way to end it. */
export function RemoteAccess({ state }: { state: RemoteControlState | undefined }) {
  // An agent's custom CSS could hide this line, or put Stop out of reach.
  useLiveUiShield(!!state?.controllers.length);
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

/** This computer: the one place remote control is turned on. */
export function ThisScreen({ onConnections }: { onConnections: () => void }) {
  const [overview, setOverview] = useState<RemoteControlOverview>();
  const [mac, setMac] = useState<ComputerOverview["support"]["macos"]>();
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  const load = useCallback((work: Promise<RemoteControlOverview> = window.klein.remote.overview()) => {
    setError("");
    void work.then(async (next) => {
      setOverview(next);
      if (next.screen.platform === "macos") setMac((await window.klein.computerOverview()).support.macos);
    }).catch((reason: unknown) => setError(cleanMessage(reason)));
  }, []);
  useEffect(() => {
    load();
    return window.klein.remote.onEvent((event) => { if (event.type === "state") load(); });
  }, [load]);
  if (!overview) return <p role={error ? "alert" : "status"} className={error ? "mc-error" : undefined}>{error || "Checking this computer’s screen…"}</p>;
  const { enabled, screen, remoteAccess, log } = overview;
  // Permission is something to fix here; anything else means it can't work.
  const possible = screen.available || screen.unavailable === "permission" || screen.unavailable === "no-screen";
  return (
    <div className="mc-content">
      {/* Asked, so that no click meant for something else turns it on: an agent's custom CSS could stretch the switch, not this. */}
      {asking && (
        <ConfirmDialog
          title="Let your devices control this computer?"
          body="Any device you paired can then see this screen, type and click here, and unlock it with your password."
          confirmLabel="Turn on"
          onClose={() => setAsking(false)}
          onConfirm={() => load(window.klein.remote.setEnabled(true))}
        />
      )}
      <div className="settings-group">
        <Row
          title="Let me control this computer from my devices"
          hint="See this screen, type and click from your iPhone or another Klein. Any device you paired can."
          more="Works while Klein runs here. Klein shows who is controlling it, and you can stop them. What they type is never saved and agents never see it. Only this switch turns it on."
        >
          {(label) => possible || enabled ? (
            <Toggle {...label} checked={enabled} onChange={(next) => (next ? setAsking(true) : load(window.klein.remote.setEnabled(false)))} />
          ) : <small>Unavailable</small>}
        </Row>
        {mac && (["screenRecording", "accessibility"] as const).map((permission) => (
          <Row
            key={permission}
            title={permission === "screenRecording" ? "Screen Recording" : "Accessibility"}
            hint={permission === "screenRecording" ? "Lets Klein Computer show your devices this screen." : "Lets Klein Computer type and click for you."}
          >
            {(label) => mac[permission]
              ? <span className="computer-done"><Check size={14} /> Granted</span>
              : <Button aria-describedby={label["aria-describedby"]} onClick={() => load(window.klein.remote.requestPermissions())}>Allow…</Button>}
          </Row>
        ))}
        {mac && !(mac.screenRecording && mac.accessibility) && (
          <Row title="Turned them on?" hint="Look for Klein Computer in System Settings → Privacy & Security.">
            {() => <Button onClick={() => load()}>Check again</Button>}
          </Row>
        )}
        {enabled && !remoteAccess && (
          <Row title="Remote Access is off" hint="Your devices reach this computer through it.">
            {() => <Button onClick={onConnections}>Set up…</Button>}
          </Row>
        )}
      </div>
      {!screen.available && !mac && screen.message && <p>{screen.message}</p>}
      {error && <p className="mc-error" role="alert">{error}</p>}
      {log.length > 0 && (
        <Disclosure title="Recent sessions" hint={<Facts text={`Last ${when(log[0]!)}`} />}>
          {log.map((entry) => (
            <div className="mc-row" key={entry.at}>
              <span className="mc-grow">{entry.device}{entry.viewOnly ? " watched" : " controlled"} {entry.screen}</span>
              <small><Facts text={`${when(entry)}${entry.address ? ` · ${entry.address}` : ""}`} /></small>
            </div>
          ))}
        </Disclosure>
      )}
    </div>
  );
}

/** A paired computer, before its screen is open. */
export function PeerScreen({ id, label, online, open }: { id: string; label: string; online: boolean; open: () => void }) {
  const [screen, setScreen] = useState<RemoteComputer | null>();
  useEffect(() => {
    if (!online) return;
    let current = true;
    setScreen(undefined);
    const look = () => void window.klein.remote.computers()
      .then((found) => { if (current) setScreen(found.find((entry) => entry.id === id) ?? null); })
      .catch(() => { if (current) setScreen(null); });
    look();
    // Turned on over there while this page is open.
    const timer = window.setInterval(look, 5000);
    return () => { current = false; window.clearInterval(timer); };
  }, [id, online]);
  if (!online) return <p>{label} is offline.</p>;
  if (screen === undefined) return <p role="status">Asking {label}…</p>;
  if (screen?.available) {
    return (
      <div className="mc-row">
        <Button variant="primary" onClick={open}><Monitor size={16} /> Open screen</Button>
        <span>{screen.locked ? "It’s locked. You can unlock it from here." : "See it, type and click from here."}</span>
      </div>
    );
  }
  return (
    <div className="mc-content">
      <p>{screen ? screen.message : `${label} doesn’t offer its screen. Turn it on at that computer, in Klein: Settings → Machines → Screen.`}</p>
    </div>
  );
}
