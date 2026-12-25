import { useEffect, useMemo, useState } from "react";
import { Laptop, Loader2, RefreshCw, ShieldCheck, Smartphone } from "./icons/index.js";
import { renderSVG } from "uqr";
import { Button, Disclosure, Segmented } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { Dialog, DialogHeader } from "./dialog.js";
import type { MobilePairing, MobileStatus } from "../shared/ipc.js";
import { ConfirmDialog } from "./menu.js";

const describe = (failure: unknown): string => (failure instanceof Error ? failure.message : String(failure));

const REVOKED =
  "The old pairing no longer works, and every paired device was disconnected. Pair again with the new QR or code below.";

/** The hosts a pairing's codes point at, to tell when the server has moved off them. */
const routeHosts = (pairing: MobilePairing): string =>
  pairing.routes.map((entry) => new URL(entry.url).hostname).join();

/** On, but devices likely can't get in: waiting for Tailscale, or on a port they don't know. */
export function mobileAttention(status: MobileStatus): boolean {
  return status.waiting !== undefined || status.portMoved !== undefined;
}

/** Mobile access status for the computer menu. */
export function mobileStatusText(status: MobileStatus): string {
  if (!status.running) return `Waiting for Tailscale: ${status.waiting ?? "not listening yet"}`;
  if (status.portMoved !== undefined) return `Port ${status.portMoved.saved} is in use, so paired devices can't connect. Click for details.`;
  const devices = status.phones ?? 0;
  const connected = devices === 0 ? "No device connected" : devices === 1 ? "1 device connected" : `${devices} devices connected`;
  return `On · ${connected}${status.url ? ` (${status.url})` : ""}`;
}

function formatRemaining(expiresAt: number, now: number): string {
  const secs = Math.max(0, Math.floor((expiresAt - now) / 1000));
  if (secs === 0) return "Expired";
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return mins > 0 ? `${mins}m ${String(rem).padStart(2, "0")}s` : `${rem}s`;
}

/**
 * Tailscale-only Remote Access dialog:
 * - iPhone & iPad: scan the crisp QR code with Klein for iOS
 * - PC & Mac: type the short 10-character Pair Code on any other computer in your Tailscale
 */
export function MobileDialog({
  initialAction = "start",
  status,
  onClose,
}: {
  /** "revoke" opens straight into minting a new token, already confirmed. */
  initialAction?: "start" | "revoke";
  status: MobileStatus;
  onClose: () => void;
}) {
  const [pairing, setPairing] = useState<MobilePairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshingCode, setRefreshingCode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [action, setAction] = useState(initialAction);
  const [attempt, setAttempt] = useState(0);
  const [mode, setMode] = useState<"ios" | "desktop">("ios");
  const [showToken, setShowToken] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Tick every second while a pair code is shown so expiry countdown stays accurate.
  useEffect(() => {
    if (pairing?.pairCode === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [pairing?.pairCode?.expiresAt]);

  const revoke = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await window.klein.revokeMobileDevices();
      if (next) setPairing(next);
      setNotice(REVOKED);
    } catch (failure) {
      setError(describe(failure));
      setNotice(null);
    } finally {
      setBusy(false);
    }
  };

  const refreshCode = async () => {
    setRefreshingCode(true);
    setError(null);
    try {
      const next = await window.klein.refreshMobilePairCode();
      setPairing(next);
      setNow(Date.now());
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setRefreshingCode(false);
    }
  };

  useEffect(() => {
    let alive = true;
    setError(null);
    const load: Promise<MobilePairing | null> = action === "revoke"
      ? window.klein.revokeMobileDevices().then((next) => {
          if (alive) setNotice(next ? REVOKED : null);
          return next;
        })
      : window.klein.connectMobile();
    load
      .then((result) => {
        if (!alive) return;
        setPairing(result);
        setOff(result === null);
        setNow(Date.now());
      })
      .catch((failure: unknown) => {
        if (alive) setError(describe(failure));
      });
    return () => {
      alive = false;
    };
  }, [action, attempt]);

  // Left on while waiting for Tailscale, and now it's up: load pairing automatically.
  useEffect(() => {
    if (!status.running || pairing !== null || (error === null && !off)) return;
    if (off) setNotice(REVOKED);
    setOff(false);
    setAction("start");
    setAttempt((count) => count + 1);
  }, [status.running]);

  // Tailscale IP changed: refresh codes automatically.
  const stale = pairing !== null && status.hosts !== undefined && routeHosts(pairing) !== status.hosts.join();
  useEffect(() => {
    if (!stale) return;
    let alive = true;
    void window.klein.connectMobile().then(
      (next) => {
        if (!alive) return;
        setPairing(next);
        setNow(Date.now());
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [stale]);

  const shown = pairing?.routes[0];
  const svg = useMemo(
    () => (shown === undefined ? null : renderSVG(shown.payload, { blackColor: "#0b0b0b", whiteColor: "#ffffff" })),
    [shown],
  );

  const start = () => {
    setAction("start");
    setAttempt((count) => count + 1);
    setOff(false);
    setNotice(null);
  };

  const stop = async () => {
    setBusy(true);
    try {
      await window.klein.stopMobile();
      onClose();
    } catch (failure) {
      setError(describe(failure));
      setBusy(false);
    }
  };

  const devices = status.phones ?? 0;
  const pairCode = pairing?.pairCode;
  const codeExpired = pairCode !== undefined && now >= pairCode.expiresAt;

  return (
    <>
      <Dialog aria-labelledby="mobile-title" className="dialog-compact mobile-dialog" onClose={onClose}>
        <DialogHeader id="mobile-title" icon={<ShieldCheck size={16} />} actions={<span className="mobile-tailscale-pill">Tailscale</span>} onClose={onClose}>Remote Access</DialogHeader>

        <div className="mobile-body">
          {error !== null && (
            <div className="dialog-error" role="alert">
              <div>{error}</div>
              {error.toLowerCase().includes("tailscale") && (
                <div className="mobile-ts-help">
                  Install and sign in to Tailscale on this computer and your other devices — no Wi-Fi or firewall setup needed.
                </div>
              )}
            </div>
          )}

          {error === null && pairing === null && !off && (
            <div className="mobile-wait" role="status">
              <Loader2 className="spin" size={16} /> Starting Tailscale remote server…
            </div>
          )}

          {off && (
            <div className="dialog-body">
              The old pairing no longer works, so devices paired with it can't reconnect.{" "}
              {status.waiting !== undefined
                ? "Waiting for Tailscale on this computer; your QR and pair code will appear automatically."
                : "Remote access is off; start it to pair your phone or another computer."}
            </div>
          )}

          {pairing !== null && shown !== undefined && (
            <>
              <Segmented<"ios" | "desktop">
                aria-label="Pair device type"
                className="mobile-routes"
                value={mode}
                options={[
                  { value: "ios", label: <><Smartphone size={14} />iPhone &amp; iPad</> },
                  { value: "desktop", label: <><Laptop size={14} />PC &amp; Mac</> },
                ]}
                onChange={setMode}
              />

              {status.portMoved !== undefined && (
                <div className="mobile-warning" role="alert">
                  <span>
                    Port {status.portMoved.saved} is in use (is <code>klein serve</code> running?), so previously paired
                    devices can't reach this computer on it. Free the port and restart Remote Access, or pair again on
                    port {status.portMoved.port}.
                  </span>
                </div>
              )}

              {mode === "ios" && svg !== null && (
                <>
                  <div className="mobile-qr" role="img" aria-label="Pairing QR code. A direct link is available under connection details." dangerouslySetInnerHTML={{ __html: svg }} />
                  <div className="dialog-hint mobile-center-hint">
                    Open <strong>Klein for iOS</strong> with Tailscale on and scan this QR code.
                  </div>
                </>
              )}

              {mode === "desktop" && pairCode !== undefined && (
                <div className="mobile-pair-card">
                  <div className="mobile-pair-label">Type this code on your other PC or Mac</div>
                  <div className="mobile-pair-code" data-expired={codeExpired ? "true" : undefined}>
                    {pairCode.code}
                  </div>
                  <div className="mobile-pair-sub" role={codeExpired ? "status" : "timer"}>
                    {codeExpired ? "Code expired — generate a new one" : `Valid for ${formatRemaining(pairCode.expiresAt, now)}`}
                  </div>
                  <div className="mobile-pair-actions">
                    <CopyButton label="Copy code" variant="primary" appearance="both" text={pairCode.code} />
                    <Button
                      disabled={refreshingCode}
                      onClick={() => void refreshCode()}
                    >
                      <RefreshCw className={refreshingCode ? "spin" : undefined} size={14} />
                      New code
                    </Button>
                  </div>
                  <div className="dialog-hint mobile-center-hint">
                    On the other computer, open <strong>Settings → Machines → Connections</strong>. Choose <strong>Add computer</strong> if needed, then enter this code.
                  </div>
                </div>
              )}

              <div className="mobile-status-strip">
                <span className="mobile-status-item">
                  <span className="mobile-meta-key">Tailscale</span>
                  <code>{pairing.tailscaleIp ?? new URL(shown.url).hostname}</code>
                </span>
                <span className="mobile-phones" role="status" data-connected={devices > 0 ? "true" : "false"}>
                  {devices === 0 ? "No devices" : devices === 1 ? "1 connected" : `${devices} connected`}
                </span>
              </div>

              <Disclosure
                title="Connection details"
                onToggle={(event) => {
                  if (!event.currentTarget.open) setShowToken(false);
                }}
              >
                <div className="mobile-meta">
                  <span className="mobile-meta-row">
                    <span className="mobile-meta-key">Server</span>
                    <code>{shown.url}</code>
                  </span>
                  <span className="mobile-meta-row">
                    <span className="mobile-meta-key">Token</span>
                    <code>{showToken ? pairing.token : `${pairing.token.slice(0, 4)}${"•".repeat(12)}`}</code>
                    <span className="mobile-meta-actions">
                      <Button size="sm" variant="link" aria-label={showToken ? "Hide token" : "Show token"} aria-expanded={showToken} onClick={() => setShowToken((value) => !value)}>
                        {showToken ? "Hide" : "Show"}
                      </Button>
                      <CopyButton size="sm" variant="link" appearance="text" label="Copy token" text={pairing.token} />
                    </span>
                  </span>
                  {pairing.fingerprint !== undefined && (
                    <span className="mobile-meta-row">
                      <span className="mobile-meta-key">Certificate</span>
                      <code>{pairing.fingerprint.match(/.{1,4}/g)?.join(" ")}</code>
                    </span>
                  )}
                  <span className="mobile-meta-row">
                    <span className="mobile-meta-key">Direct link</span>
                    <span className="mobile-meta-actions">
                      <CopyButton size="sm" variant="link" appearance="text" label="Copy klein:// link" text={shown.payload} />
                    </span>
                  </span>
                </div>
              </Disclosure>

              {notice !== null && <div className="dialog-hint" role="status">{notice}</div>}
            </>
          )}
        </div>

        <div className="dialog-actions">
          {error !== null && pairing === null ? (
            <>
              {status.waiting !== undefined && (
                <Button disabled={busy} onClick={() => void stop()}>
                  Turn off remote
                </Button>
              )}
              <Button
                variant="primary"
                autoFocus
                disabled={busy}
                onClick={() => setAttempt((count) => count + 1)}
              >
                Try again
              </Button>
            </>
          ) : off && status.waiting !== undefined ? (
            <>
              <Button disabled={busy} onClick={() => void stop()}>
                Turn off remote
              </Button>
              <Button variant="primary" autoFocus onClick={onClose}>
                Close
              </Button>
            </>
          ) : off ? (
            <>
              <Button onClick={onClose}>Close</Button>
              <Button variant="primary" autoFocus onClick={start}>
                Start remote server
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="danger-ghost"
                className="mobile-revoke"
                disabled={busy || pairing === null}
                onClick={() => setConfirmRevoke(true)}
              >
                Revoke all devices
              </Button>
              <Button disabled={busy} onClick={() => void stop()}>
                Turn off remote
              </Button>
            </>
          )}
        </div>
      </Dialog>
      {confirmRevoke && (
        <ConfirmDialog
          body="Every phone and computer paired with this machine will be disconnected and will need to pair again."
          confirmLabel="Revoke"
          danger
          title="Revoke paired devices?"
          onClose={() => setConfirmRevoke(false)}
          onConfirm={() => void revoke()}
        />
      )}
    </>
  );
}
