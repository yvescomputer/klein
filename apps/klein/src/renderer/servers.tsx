import { useCallback, useEffect, useRef, useState } from "react";
import { Laptop, Loader2, Plus, RefreshCw, Terminal } from "./icons/index.js";
import { Button, Disclosure, IconButton, ItemButton, LabeledField, Row, TextField } from "./controls.js";
import { decodePairCode, formatPairCode } from "../shared/pair-code.js";
import { showMachines } from "./machine-status.js";
import { isSecureServerUrl, parseConnectLink } from "../shared/ipc.js";
import type { AddServerRequest, ConnectionInfo, MobileStatus, TailscaleDiscovery, UpdateServerRequest } from "../shared/ipc.js";
import { ConfirmDialog, MenuButton } from "./menu.js";
import { connectionStatusText } from "./state.js";

/**
 * An address typed without a scheme (and not half way through one) is
 * dialed as wss://, klein serve's default, so it needs the pin field too.
 */
function schemeless(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed !== "" &&
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) &&
    !/^(w|ws|wss|h|ht|htt|http|https)(:\/{0,2})?$/i.test(trimmed)
  );
}

function cleanIpcError(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "");
}

export function remoteAccessHint(mobile?: MobileStatus): string {
  if (mobile?.waiting !== undefined) return "On, waiting for Tailscale to connect.";
  if (!mobile?.running) return "Allow a phone or another computer to connect here over Tailscale.";
  if (mobile.portMoved !== undefined) return `Listening on port ${mobile.portMoved.port}. Paired devices need the new code.`;
  const devices = mobile.phones ?? 0;
  return `On via Tailscale. ${devices === 0 ? "No device" : devices === 1 ? "1 device" : `${devices} devices`} connected.`;
}

/**
 * Manage Tailscale connections to other computers running Klein or `klein serve`.
 * Most connections only need the pair code shown on the other computer.
 */
export function ConnectionsSection({
  mobile,
  onOpenMobile,
  onTerminal,
  revealSetup,
  connections,
  reconnecting,
  chatsOn,
  onAdd,
  onPairCode,
  onUpdate,
  onRemove,
  onReconnect,
}: {
  mobile: MobileStatus;
  onTerminal: (id: string) => void;
  revealSetup: boolean;
  /** Open the pairing dialog and start the local server on request. */
  onOpenMobile: () => void;
  connections: ConnectionInfo[];
  /** Servers with a Reconnect in flight. */
  reconnecting: ReadonlySet<string>;
  /** How many saved chats ran on a connection, for the Remove confirmation. */
  chatsOn: (connectionId: string) => number;
  onAdd: (request: AddServerRequest) => Promise<void>;
  onPairCode?: (code: string, label?: string) => Promise<void>;
  onUpdate: (request: UpdateServerRequest) => Promise<void>;
  onRemove: (id: string) => void;
  onReconnect: (id: string) => void;
}) {
  /** The saved server the manual form edits; null while adding a new one. */
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const saved = connections.filter((entry) => entry.kind === "remote");
  const showSetup = !editing && (adding || revealSetup || !saved.length);
  const manual = useRef<HTMLDetailsElement>(null);

  // Quick Pair Code state
  const [pairCode, setPairCode] = useState("");
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const codeField = useRef<HTMLInputElement>(null);

  // Tailscale peer discovery state
  const [discovery, setDiscovery] = useState<TailscaleDiscovery | null>(null);
  const [discovering, setDiscovering] = useState(false);

  // Manual / edit form state
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ConnectionInfo | null>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);

  const decodedCode = decodePairCode(pairCode);
  const secure = isSecureServerUrl(url) || schemeless(url);
  const ready = url.trim() !== "" && (editing !== null || token.trim() !== "");

  const scanPeers = useCallback(async () => {
    setDiscovering(true);
    try {
      const result = await window.klein.discoverTailscalePeers();
      setDiscovery(result);
    } catch {
      // Discovery is purely helpful; Pair Codes work even without the CLI.
    } finally {
      setDiscovering(false);
    }
  }, []);

  useEffect(() => {
    if (showSetup) void scanPeers();
  }, [scanPeers, showSetup]);

  const reset = () => {
    if (manual.current) manual.current.open = false;
    setAdding(false);
    setPairCode("");
    setPairError(null);
    requestAnimationFrame(() => (addButton.current ?? codeField.current)?.focus());
    setEditing(null);
    setLabel("");
    setUrl("");
    setToken("");
    setFingerprint("");
    setError(null);
  };

  const edit = (connection: ConnectionInfo) => {
    setEditing(connection.id);
    setLabel(connection.label === connection.url ? "" : connection.label);
    setUrl(connection.url ?? "");
    setToken("");
    setFingerprint(connection.fingerprint ?? "");
    setError(null);
    setTimeout(() => {
      (connection.status === "blocked" ? tokenField : urlField).current?.focus();
    }, 0);
  };

  const submitPairCode = async () => {
    if (pairBusy || decodedCode === undefined) return;
    setPairBusy(true);
    setPairError(null);
    try {
      if (onPairCode !== undefined) {
        await onPairCode(decodedCode.formatted);
      } else {
        await window.klein.pairWithCode(decodedCode.formatted);
      }
      reset();
    } catch (failure) {
      setPairError(cleanIpcError(failure));
    } finally {
      setPairBusy(false);
    }
  };

  /** A pasted klein://connect link (the QR code's text) fills every field at once. */
  const applyLink = (link: NonNullable<ReturnType<typeof parseConnectLink>>) => {
    setError(null);
    setUrl(link.url);
    setToken(link.token);
    setFingerprint(link.fingerprint ?? "");
    if (!label.trim() && link.name !== undefined) setLabel(link.name);
  };

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const pinned = secure ? fingerprint.trim() : "";
      if (editing !== null) {
        await onUpdate({
          id: editing,
          label: label.trim(),
          url: url.trim(),
          ...(token.trim() ? { token: token.trim() } : {}),
          ...(pinned ? { fingerprint: pinned } : {}),
        });
      } else {
        await onAdd({
          label: label.trim(),
          url: url.trim(),
          token: token.trim(),
          ...(pinned ? { fingerprint: pinned } : {}),
        });
      }
      reset();
    } catch (failure) {
      setError(cleanIpcError(failure));
    } finally {
      setBusy(false);
    }
  };

  const removeChats = removing !== null ? chatsOn(removing.id) : 0;
  const savedHosts = new Set(
    saved
      .filter((entry) => entry.url !== undefined)
      .map((entry) => {
        try {
          return new URL(entry.url!).hostname;
        } catch {
          return "";
        }
      }),
  );
  const discoveredPeers = (discovery?.peers ?? []).filter((peer) => peer.online && !savedHosts.has(peer.ip));

  const manualForm = (
    <form
      className="server-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {editing !== null && <h3 className="settings-subhead">Edit connection</h3>}
      <div className="field-grid">
        <LabeledField label="Name">
          <TextField
            placeholder="Optional"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </LabeledField>
        <LabeledField label="Address">
          <TextField
            placeholder="wss://100.x.y.z:12199 or klein:// link"
            ref={urlField}
            spellCheck={false}
            value={url}
            onChange={(event) => {
              const link = parseConnectLink(event.target.value);
              if (link) applyLink(link);
              else setUrl(event.target.value);
            }}
          />
        </LabeledField>
      </div>
      <LabeledField label="Token">
        <TextField
          autoComplete="off"
          placeholder={editing !== null ? "Leave blank to keep the saved token" : "From klein serve"}
          ref={tokenField}
          type="password"
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </LabeledField>
      {secure && (
        <LabeledField label="Certificate SHA-256">
          <TextField
            placeholder="Required for a self-signed certificate"
            spellCheck={false}
            value={fingerprint}
            onChange={(event) => setFingerprint(event.target.value)}
          />
        </LabeledField>
      )}
      {error !== null && <div className="dialog-error" role="alert">{error}</div>}
      <div className="dialog-actions">
        <span className="dialog-hint">
          Requires Tailscale (<code>100.64/10</code> or <code>*.ts.net</code>)
        </span>
        {editing !== null && (
          <Button onClick={reset}>
            Cancel
          </Button>
        )}
        <Button variant="primary" disabled={busy || !ready} type="submit">
          {busy ? (
            <Loader2 className="spin" size={14} />
          ) : editing !== null ? null : (
            <Plus size={14} />
          )}
          {editing !== null ? "Save" : "Add connection"}
        </Button>
      </div>
    </form>
  );

  return (
    <div
      className="settings-servers settings-section"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && (editing !== null || adding) && !removing && !busy && !pairBusy) {
          event.preventDefault();
          event.stopPropagation();
          reset();
        }
      }}
    >
      <div className="server-heading">
        <h3>{showSetup ? "Add a computer" : "Saved computers"}</h3>
        {saved.length > 0 && !editing && !revealSetup && (
          <Button
            ref={addButton}
            variant={adding ? "secondary" : "primary"}
            disabled={pairBusy || busy}
            aria-expanded={adding}
            onClick={() => {
              if (adding) return reset();
              setAdding(true);
              requestAnimationFrame(() => codeField.current?.focus());
            }}
          >
            {adding ? "Cancel" : <><Plus size={14} />Add computer</>}
          </Button>
        )}
      </div>
      {showSetup && (
        <form
          className="server-code-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPairCode();
          }}
        >
          <div className="server-code-row">
            <TextField
              aria-label="Pair Code"
              aria-invalid={pairError !== null}
              autoComplete="off"
              className="server-code-input"
              maxLength={16}
              placeholder="Enter a pair code or paste a link"
              ref={codeField}
              spellCheck={false}
              value={pairCode}
              onChange={(event) => {
                setPairError(null);
                setPairCode(formatPairCode(event.target.value));
              }}
              onPaste={(event) => {
                // Read the full link before the code input's length limit truncates it.
                const link = parseConnectLink(event.clipboardData.getData("text/plain"));
                if (!link) return;
                event.preventDefault();
                setPairCode("");
                setPairError(null);
                applyLink(link);
                if (manual.current) manual.current.open = true;
                urlField.current?.focus();
              }}
            />
            <Button
              variant="primary"
              disabled={pairBusy || decodedCode === undefined}
              type="submit"
            >
              {pairBusy && <Loader2 className="spin" size={14} />}
              Connect
            </Button>
          </div>
          {pairError !== null ? (
            <div className="dialog-error" role="alert">{pairError}</div>
          ) : (
            <div className="dialog-hint">
              Get the code from <strong>Remote Access → PC &amp; Mac</strong> on the other computer or run <code>klein serve</code> there.
            </div>
          )}

          {discoveredPeers.length > 0 && (
            <div className="server-peers">
              <div className="server-peers-head">
                <span>Online on your Tailscale</span>
                <IconButton
                  size="xs"
                  aria-label="Refresh Tailscale computers"
                  disabled={discovering}
                  onClick={() => void scanPeers()}
                >
                  <RefreshCw className={discovering ? "spin" : undefined} size={12} />
                </IconButton>
              </div>
              {discoveredPeers.map((peer) => (
                <ItemButton
                  kind="row"
                  className="server-peer-row"
                  key={peer.id}
                  onClick={() => codeField.current?.focus()}
                >
                  <Laptop size={14} />
                  <span className="server-peer-name">{peer.kleinHostName ?? peer.hostName}</span>
                  <code className="server-peer-ip">{peer.ip}</code>
                  {peer.kleinRunning ? (
                    <span className="server-peer-badge" data-ready="true">
                      {peer.pairCodeActive ? "Code ready" : "Klein running"}
                    </span>
                  ) : (
                    <span className="server-peer-badge">Online</span>
                  )}
                </ItemButton>
              ))}
            </div>
          )}
        </form>
      )}

      {showSetup && (
        <Disclosure ref={manual} title="Manual setup">
          {manualForm}
        </Disclosure>
      )}
      {saved.length > 0 && (
        <div className="server-list">
          {showSetup && <h3>Saved computers</h3>}
          {saved.map((connection) => {
            const pending = reconnecting.has(connection.id) || connection.status === "connecting";
            return (
              <div key={connection.id}>
                <div className="server-row" data-editing={connection.id === editing || undefined}>
                  <Laptop size={16} aria-hidden="true" />
                  <span className="server-text">
                    <span className="server-label">{connection.label}</span>
                    <span className="server-meta" title={connection.url}>{connection.url}</span>
                    {connection.error && !pending && <span className="server-error">{connection.error}</span>}
                  </span>
                  <span className="server-status" title={connection.error}>
                    <span className="conn-dot" data-error={connection.error ? "" : undefined} data-status={connection.status} />
                    {pending ? "Connecting…" : connection.error ? "Offline" : connectionStatusText(connection)}
                  </span>
                  {connection.status === "connected" && (
                    <IconButton aria-label={`Open terminal on ${connection.label}`} onClick={() => onTerminal(connection.id)}>
                      <Terminal size={16} />
                    </IconButton>
                  )}
                  <MenuButton
                    label={`Actions for ${connection.label}`}
                    items={[
                      { label: "Edit connection", onSelect: () => edit(connection) },
                      { label: "Reconnect", disabled: pending, onSelect: () => onReconnect(connection.id) },
                      { label: "Remove", divided: true, danger: true, onSelect: () => setRemoving(connection) },
                    ]}
                  />
                </div>
                {editing === connection.id && manualForm}
              </div>
            );
          })}
        </div>
      )}
      <div className="settings-group server-host">
        <Row title="Remote Access" hint={remoteAccessHint(mobile)}>
          {(label) => (
            <Button aria-describedby={label["aria-describedby"]} onClick={onOpenMobile}>
              {mobile.running || mobile.waiting !== undefined ? "Manage access…" : "Pair a device…"}
            </Button>
          )}
        </Row>
        <Row title="Remote control" hint="Use this computer’s screen from your phone, even to enter a password.">
          {(label) => <Button aria-describedby={label["aria-describedby"]} onClick={() => showMachines({ section: "Screen", id: "local" })}>Set up…</Button>}
        </Row>
      </div>
      {removing !== null && (
        <ConfirmDialog
          body={
            removeChats > 0
              ? `${removeChats === 1 ? "1 chat ran on it. It stays" : `${removeChats} chats ran on it. They stay`} in your history, but can't continue until you add this server again.`
              : "Its address, token and certificate pin are forgotten."
          }
          confirmLabel="Remove"
          danger
          title={`Remove ${removing.label}?`}
          onClose={() => {
            setRemoving(null);
            codeField.current?.focus();
          }}
          onConfirm={() => {
            if (removing.id === editing) reset();
            onRemove(removing.id);
          }}
        />
      )}
    </div>
  );
}
