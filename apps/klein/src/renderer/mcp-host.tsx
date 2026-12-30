import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, Plus, Server } from "./icons/index.js";
import { Button, Row, Segmented, TextField, Toggle } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { Facts } from "./facts.js";
import type { ConnectionInfo, McpHostAction, McpHostStatus, McpKeyInfo } from "../shared/ipc.js";
import { Select } from "./select.js";
import { WORKING_MODE_OPTIONS, modeLabel, type ChatMode } from "../shared/chat-modes.js";

const HOST_KEY = "klein.mcpHost";

function rememberedHost(): string | null {
  try {
    return localStorage.getItem(HOST_KEY);
  } catch {
    return null;
  }
}

function rememberHost(id: string): void {
  try {
    localStorage.setItem(HOST_KEY, id);
  } catch {
    // A convenience only.
  }
}

function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (Error: |RemoteError: )?/, "");
}

function relative(time: number): string {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(time).toLocaleDateString();
}

/** Ready-made client configs for a fresh key. */
function clientSnippets(url: string, secret: string): Array<{ id: string; label: string; text: string }> {
  return [
    {
      id: "claude-code",
      label: "Claude Code",
      text: `claude mcp add --transport http klein ${url} --header "Authorization: Bearer ${secret}"`,
    },
    {
      id: "json",
      label: "JSON (Cursor, .mcp.json…)",
      text: JSON.stringify(
        { mcpServers: { klein: { type: "http", url, headers: { Authorization: `Bearer ${secret}` } } } },
        null,
        2,
      ),
    },
  ];
}

function NewKey({ url, secret, onDone }: { url: string; secret: string; onDone: () => void }) {
  const snippets = clientSnippets(url, secret);
  const [shown, setShown] = useState(snippets[0]!.id);
  const snippet = snippets.find((entry) => entry.id === shown) ?? snippets[0]!;
  return (
    <div className="mcp-secret">
      <div className="mcp-secret-head">
        <KeyRound size={14} />
        <span>Copy this key now. It won't be shown again.</span>
      </div>
      <div className="mcp-code">
        <code>{secret}</code>
        <CopyButton label="Copy key" text={secret} />
      </div>
      <Segmented
        aria-label="Client configuration"
        className="mcp-snippet-tabs"
        value={shown}
        options={snippets.map((entry) => ({ value: entry.id, label: entry.label }))}
        onChange={setShown}
      />
      <div className="mcp-code mcp-code-block">
        <pre>{snippet.text}</pre>
        <CopyButton label={`Copy ${snippet.label} config`} text={snippet.text} />
      </div>
      <div className="mcp-secret-foot">
        <Button onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function KeyRow({ entry, onRevoke }: { entry: McpKeyInfo; onRevoke: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirming]);
  return (
    <div className="settings-row mcp-key">
      <div className="settings-label">
        <span>{entry.name}</span>
        <small>
          <code>{entry.prefix}…</code><Facts text={` · ${modeLabel(entry.maxMode)} · created ${relative(entry.createdAt)} · `} />
          {entry.lastUsedAt !== undefined ? `used ${relative(entry.lastUsedAt)}` : "never used"}
        </small>
      </div>
      <Button
        variant={confirming ? "danger" : "secondary"}
        disabled={busy}
        onClick={() => {
          if (!confirming) {
            setConfirming(true);
            return;
          }
          setBusy(true);
          void onRevoke().finally(() => setBusy(false));
        }}
      >
        {busy ? <Loader2 className="spin" size={14} /> : null}
        {confirming ? "Revoke now" : "Revoke"}
      </Button>
    </div>
  );
}

/**
 * Klein's own MCP endpoint, hosted by `klein serve` on one of the user's
 * servers: on/off, the address clients use, and API keys.
 */
export function KleinMcpSection({
  connections,
  onAddServer,
}: {
  connections: ConnectionInfo[];
  onAddServer: () => void;
}) {
  const remotes = connections.filter((connection) => connection.kind === "remote");
  const [hostId, setHostId] = useState<string | null>(() => {
    const remembered = rememberedHost();
    return remotes.find((entry) => entry.id === remembered)?.id ?? remotes[0]?.id ?? null;
  });
  const host = remotes.find((entry) => entry.id === hostId) ?? remotes[0];
  const [status, setStatus] = useState<McpHostStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publicUrl, setPublicUrl] = useState("");
  const [keyName, setKeyName] = useState("");
  const [keyMode, setKeyMode] = useState<ChatMode>("accept-edits");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ secret: string } | null>(null);

  const run = useCallback(
    async (action: McpHostAction) => {
      if (host === undefined) return undefined;
      setError(null);
      try {
        const result = await window.klein.mcpHost(host.id, action);
        setStatus(result.status);
        return result;
      } catch (failure) {
        setError(describe(failure));
        return undefined;
      }
    },
    [host],
  );

  // Fetch on picking a server, and again once it comes back online.
  const hostStatus = host?.status;
  useEffect(() => {
    if (host === undefined) return;
    let current = true;
    setLoading(true);
    setStatus(null);
    setCreated(null);
    void window.klein
      .mcpHost(host.id, { kind: "status" })
      .then(
        (result) => {
          if (!current) return;
          setStatus(result.status);
          setPublicUrl(result.status.publicUrl ?? "");
          setError(null);
        },
        (failure: unknown) => current && setError(describe(failure)),
      )
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [host?.id, hostStatus === "connected"]);

  if (host === undefined) {
    return (
      <div className="settings-empty">
        <Server size={20} />
        <p>Klein MCP requires a server running <code>klein serve</code>.</p>
        <Button variant="primary" onClick={onAddServer}>
          <Plus size={14} /> Add a server
        </Button>
      </div>
    );
  }

  const address = status?.publicUrl ?? status?.url ?? "";

  const canIssue = (value: ChatMode) => host.permissionModes?.includes(value) ?? true;
  const ceiling = canIssue(keyMode) ? keyMode : WORKING_MODE_OPTIONS.find(({ value }) => canIssue(value))?.value;
  const createKey = async () => {
    if (!keyName.trim() || creating || !ceiling) return;
    setCreating(true);
    const result = await run({ kind: "create-key", name: keyName.trim(), maxMode: ceiling });
    setCreating(false);
    if (result?.created !== undefined) {
      setCreated({ secret: result.created.secret });
      setKeyName("");
    }
  };

  return (
    <>
      <section className="settings-section">
        <div className="settings-group">
          <Row title="Server">
            {(label) => (
              <Select
                {...label}
                options={remotes.map((entry) => ({ value: entry.id, label: entry.label }))}
                value={host.id}
                onChange={(id) => {
                  rememberHost(id);
                  setHostId(id);
                }}
              />
            )}
          </Row>
          {loading ? (
            <div className="settings-row settings-loading">
              <Loader2 className="spin" size={14} /> Asking {host.label}…
            </div>
          ) : status === null ? null : (
            <>
              <Row hint="Clients need an API key." title="Serve MCP clients">
                {(label) => (
                  <Toggle
                    {...label}
                    checked={status.enabled}
                    onChange={(enabled) => void run({ kind: "configure", enabled })}
                  />
                )}
              </Row>
              <Row title="Address">
                {() => (
                  <span className="mcp-address">
                    <code title={address}>{address}</code>
                    <CopyButton label="Copy address" text={address} />
                  </span>
                )}
              </Row>
              <Row hint="Use the proxy address if the server is behind one." title="Public URL">
                {(label) => (
                <TextField
                  mono
                  {...label}
                  placeholder="https://…/mcp"
                  spellCheck={false}
                  value={publicUrl}
                  onBlur={() => {
                    if (publicUrl.trim() !== (status.publicUrl ?? "")) {
                      void run({ kind: "configure", publicUrl: publicUrl.trim() || null }).then((result) =>
                        setPublicUrl(result?.status.publicUrl ?? publicUrl),
                      );
                    }
                  }}
                  onChange={(event) => setPublicUrl(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                />
                )}
              </Row>
            </>
          )}
        </div>
        {error !== null && <div className="dialog-error">{error}</div>}
      </section>

      {status !== null && !loading && (
        <section className="settings-section">
          <h3>API keys</h3>
          <p className="settings-note">
            Every key can read all sessions on {host.label}. Sessions with broader permissions are read-only.
          </p>
          {created !== null && <NewKey secret={created.secret} url={address} onDone={() => setCreated(null)} />}
          <div className="settings-group">
            {status.keys.length === 0 && (
              <div className="settings-row settings-loading">No keys yet.</div>
            )}
            {status.keys.map((entry) => (
              <KeyRow
                entry={entry}
                key={entry.id}
                onRevoke={async () => {
                  await run({ kind: "revoke-key", keyId: entry.id });
                }}
              />
            ))}
            {ceiling === undefined ? <p className="settings-note">Key creation is restricted on this server.</p> : (
              <div className="settings-row mcp-new-key">
                <TextField
                  placeholder="New key, e.g. Claude on my laptop"
                  value={keyName}
                  onChange={(event) => setKeyName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void createKey();
                  }}
                />
                <Select
                  aria-label="Highest permission mode"
                  confirmSelection
                  options={WORKING_MODE_OPTIONS.filter(({ value }) => canIssue(value)).map(({ value, label }) => ({
                    value,
                    label: `Up to ${label}`,
                  }))}
                  value={ceiling}
                  onChange={setKeyMode}
                />
                <Button
                  variant="primary"
                  disabled={creating || !keyName.trim()}
                  onClick={() => void createKey()}
                >
                  {creating ? <Loader2 className="spin" size={14} /> : <Plus size={14} />} Create
                </Button>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
