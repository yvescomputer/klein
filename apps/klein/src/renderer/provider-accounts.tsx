// The accounts of each provider: who is signed in, which one is in use, and
// one button to add another. Settings and the welcome show the same rows.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AccountSwitching, ProviderAccountStatus, ProviderId, ProviderStatus } from "@klein-kit/core";
import { AGENT_SETUP } from "../shared/agent-setup.js";
import { ACCOUNT_LABELS, accountInUse, canSignIn, isUnfinished, OWN_ACCOUNT, SIGN_IN_PROVIDERS, type AccountSignIn } from "../shared/provider-accounts.js";
import type { ConnectionInfo } from "../shared/ipc.js";
import { heldUp, useStanding } from "./account-standing.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { Button, ButtonLink, Checkbox, Disclosure, Row, Segmented, SelectField, TextArea, TextField } from "./controls.js";
import { useMinuteClock } from "./hooks.js";
import { ExternalLink, Loader2, Plus } from "./icons/index.js";
import { ConfirmDialog, MENU_SEPARATOR, MenuButton, type MenuEntry } from "./menu.js";
import { SETUP_EVENT } from "./recovery.js";
import { PROVIDER_LABELS } from "./state.js";

/** Who the accounts are with, and the agents here that use them where the names differ. */
const PROVIDER_NOTES: Partial<Record<ProviderId, string>> = { codex: "Codex", antigravity: "Antigravity", cursor: "Grok, SpaceXSI" };

const SWITCHING: Record<AccountSwitching, { label: string; hint: string }> = {
  automatic: { label: "Automatic", hint: "When one is used up, Klein goes on with the next and says so in the chat." },
  manual: { label: "Manual", hint: "When one is used up, the chat stops and asks you." },
};

/** What happens once an account is used up. In Settings, and in the setup once there are two. */
export function SwitchingRow() {
  // It is the same for every provider.
  const switching = useStanding("claude")?.switching;
  const [chosen, setChosen] = useState<AccountSwitching>();
  const value = chosen ?? switching;
  if (value === undefined) return null;
  return (
    <Row title="Switching accounts" hint={SWITCHING[value].hint}>
      {(label) => (
        <Segmented
          {...label}
          value={value}
          options={(["automatic", "manual"] as const).map((entry) => ({ value: entry, label: SWITCHING[entry].label }))}
          onChange={(next) => {
            setChosen(next);
            void window.klein.accounts.setSwitching(next).catch(() => setChosen(undefined));
          }}
        />
      )}
    </Row>
  );
}

export const ACCOUNTS_SEARCH = `Switching accounts ${Object.values(SWITCHING).map(({ label, hint }) => `${label} ${hint}`).join(" ")}`;

const describe = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/** The sign-in that is open now, whichever page started it. */
export function useSignIn(): AccountSignIn | null {
  const [signIn, setSignIn] = useState<AccountSignIn | null>(null);
  useEffect(() => {
    let live = true;
    let heard = false;
    const off = window.klein.accounts.subscribe((update) => {
      heard = true;
      setSignIn(update.signIn);
    });
    void window.klein.accounts.signingIn().then((state) => { if (live && !heard) setSignIn(state); }, () => undefined);
    return () => { live = false; off(); };
  }, []);
  return signIn;
}

export interface AccountList {
  provider: ProviderId;
  /** Null until they are first read. */
  accounts: ProviderAccountStatus[] | null;
  signIn: AccountSignIn | null;
  error: string | undefined;
  /** The account whose label is being written. */
  naming: string | undefined;
  setNaming: (id: string | undefined) => void;
  /** Adds one more account, or signs in again to the one named. */
  start: (id?: string) => void;
  change: (work: () => Promise<unknown>) => Promise<void>;
}

export function useAccountList(provider: ProviderId, signIn: AccountSignIn | null, enabled = true): AccountList {
  const [accounts, setAccounts] = useState<ProviderAccountStatus[] | null>(null);
  const [error, setError] = useState<string>();
  const [naming, setNaming] = useState<string>();
  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current;
    const found = await window.klein.accounts.list(provider);
    if (turn === latest.current) setAccounts(found);
  }, [provider]);
  useEffect(() => {
    if (!enabled) return;
    const look = () => void load().catch((failure: unknown) => setError(describe(failure)));
    look();
    // One may have been signed in, or used up, while the window was away.
    window.addEventListener("focus", look);
    const off = window.klein.accounts.subscribe((update) => { if (update.changed) look(); });
    return () => { latest.current++; off(); window.removeEventListener("focus", look); };
  }, [enabled, load]);
  const change = async (work: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await work();
      await load();
    } catch (failure) {
      setError(describe(failure));
    }
  };
  const start = (id?: string) => void change(async () => {
    const account = await window.klein.accounts.signIn(provider, id);
    if (account !== undefined && id === undefined) setNaming(account.id);
  });
  return { provider, accounts, signIn, error, naming, setNaming, start, change };
}

function standing(account: ProviderAccountStatus, using: ProviderAccountStatus | undefined, alone: boolean, switching: AccountSwitching, now: number): string {
  return heldUp(account, now) ?? (alone ? "" : account.id === using?.id ? "In use" : switching === "automatic" ? "Next" : "Ready");
}

/** What an account is called, written in place. Most are one of two words. */
function LabelField({ account, taken, onDone }: { account: ProviderAccountStatus; taken: readonly string[]; onDone: (label?: string) => void }) {
  const [label, setLabel] = useState(account.label ?? "");
  const done = useRef(false);
  const finish = (value?: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <form
      className="account-label"
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) finish(label); }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        finish();
      }}
      onSubmit={(event) => { event.preventDefault(); finish(label); }}
    >
      <TextField
        autoFocus
        aria-label={`Label for ${account.email ?? account.name}`}
        maxLength={60}
        placeholder="Label"
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        onFocus={(event) => event.target.select()}
      />
      {ACCOUNT_LABELS.filter((entry) => !taken.includes(entry)).map((entry) => (
        // Pressed, not clicked: the field lets go first otherwise, and saves what it had.
        <Button key={entry} size="sm" onMouseDown={(event) => event.preventDefault()} onClick={() => finish(entry)}>{entry}</Button>
      ))}
    </form>
  );
}

function AccountRow({ account, alone, list, using, switching, now }: {
  account: ProviderAccountStatus; alone: boolean; list: AccountList; using: ProviderAccountStatus | undefined; switching: AccountSwitching; now: number;
}) {
  const { provider, signIn, naming, setNaming, start, change } = list;
  const [removing, setRemoving] = useState(false);
  const accounts = list.accounts ?? [];
  const own = account.id === OWN_ACCOUNT;
  const api = window.klein.accounts;
  const status = standing(account, using, alone, switching, now);
  const signsIn = canSignIn(provider) && (own || account.loginCommand !== undefined);
  const items: MenuEntry[] = [
    ...(alone || account.preferred || !account.enabled || account.signedIn === false ? []
      : [{ label: "Use this account", onSelect: () => void change(() => api.prefer(provider, account.id)) }]),
    { label: account.label === undefined ? "Add label" : "Edit label", onSelect: () => setNaming(account.id) },
    ...(signsIn ? [{ label: "Sign in again", disabled: signIn !== null, onSelect: () => start(account.id) }] : []),
    ...(own ? [] : [
      { label: account.enabled ? "Turn off" : "Turn on", onSelect: () => void change(() => api.change(provider, account.id, { enabled: !account.enabled })) },
      MENU_SEPARATOR,
      { label: "Remove", danger: true, onSelect: () => setRemoving(true) },
    ]),
  ];
  return (
    <li className="account-row" data-off={account.enabled ? undefined : "true"}>
      {naming === account.id ? (
        <LabelField
          account={account}
          taken={accounts.flatMap((entry) => (entry.id !== account.id && entry.label !== undefined ? [entry.label] : []))}
          onDone={(label) => {
            setNaming(undefined);
            if (label !== undefined && label.trim() !== (account.label ?? "")) void change(() => api.change(provider, account.id, { label }));
          }}
        />
      ) : (
        <span className="account-who">
          <span className="account-name">{account.name}</span>
          {account.label !== undefined && account.email !== undefined && <span className="account-email">{account.email}</span>}
        </span>
      )}
      <span className="account-status" data-state={status === "In use" ? "using" : undefined}>{status}</span>
      {account.signedIn === false && account.enabled && signsIn && (
        <Button size="sm" aria-label={`Sign in to ${account.name}`} disabled={signIn !== null} onClick={() => start(account.id)}>Sign in</Button>
      )}
      <MenuButton items={items} label={`More for ${account.name}`} />
      {removing && createPortal(
        <ConfirmDialog
          title={`Remove ${account.name}?`}
          body="Klein stops using this account. Your chats stay."
          danger
          confirmLabel="Remove"
          onClose={() => setRemoving(false)}
          onConfirm={() => void change(() => api.remove(provider, account.id))}
        />,
        document.body,
      )}
    </li>
  );
}

/** A provider's accounts in the order Klein uses them, and a sign-in on its way. */
export function AccountRows({ list }: { list: AccountList }) {
  const now = useMinuteClock();
  const { provider, signIn, error } = list;
  const accounts = list.accounts?.filter((account) => !isUnfinished(account)) ?? null;
  const switching = useStanding(provider)?.switching ?? "automatic";
  const using = accountInUse(accounts ?? [], now, switching);
  const here = signIn?.provider === provider ? signIn : null;
  return (
    <>
      {accounts !== null && (
        <ul className="account-rows" aria-label={`${AGENT_SETUP[provider].account} accounts`}>
          {accounts.map((account) => (
            <AccountRow key={account.id} account={account} alone={accounts.length < 2} list={list} now={now} switching={switching} using={using} />
          ))}
        </ul>
      )}
      {here !== null && (
        <div className="account-progress">
          <span role="status">
            <Loader2 aria-hidden="true" className="spin" size={14} />
            {here.status === "checking" ? "Checking…" : here.status === "starting" ? "Opening your browser…" : "Sign in to the account in your browser."}
          </span>
          {here.url !== undefined && here.status === "browser" && (
            <ButtonLink size="sm" variant="ghost" href={here.url} target="_blank" rel="noreferrer">Open page <ExternalLink size={14} /></ButtonLink>
          )}
          <Button size="sm" variant="ghost" onClick={() => void window.klein.accounts.stop()}>Cancel</Button>
        </div>
      )}
      {here === null && error !== undefined && <p className="account-error" role="alert">{error}</p>}
    </>
  );
}

function ProviderGroup({ provider, signIn, add, onAdded }: { provider: ProviderId; signIn: AccountSignIn | null; add: boolean; onAdded: () => void }) {
  const list = useAccountList(provider, signIn);
  const started = useRef(false);
  const { start } = list;
  useEffect(() => {
    if (!add || started.current) return;
    started.current = true;
    onAdded();
    start();
  }, [add, onAdded, start]);
  const own = list.accounts?.find((account) => account.id === OWN_ACCOUNT);
  return (
    <section className="account-group" aria-label={AGENT_SETUP[provider].account}>
      <header>
        <BrandIcon brand={PROVIDER_BRANDS[provider]} size={16} />
        <h3>{AGENT_SETUP[provider].account}</h3>
        {PROVIDER_NOTES[provider] !== undefined && <span className="account-note">{PROVIDER_NOTES[provider]}</span>}
        {canSignIn(provider) && (
          <Button
            size="sm"
            aria-label={`Add account for ${AGENT_SETUP[provider].account}`}
            // The first one comes first: its row has the button.
            disabled={signIn !== null || own?.signedIn === false}
            onClick={() => start()}
          >
            <Plus size={14} /> Add account
          </Button>
        )}
      </header>
      <AccountRows list={list} />
    </section>
  );
}

/** A provider's accounts on another computer. Signing in and out happens there; here one is chosen. */
function ElsewhereGroup({ provider, connection }: { provider: ProviderId; connection: ConnectionInfo }) {
  const now = useMinuteClock();
  const found = useStanding(provider, { connectionId: connection.id, again: connection.status });
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState(false);
  const accounts = found?.accounts ?? [];
  // With one there is nothing to choose.
  if (accounts.length < 2) return null;
  const using = accountInUse(accounts, now, found!.switching);
  const label = `${AGENT_SETUP[provider].account} on ${connection.label}`;
  const use = async (id: string) => {
    setError(undefined);
    setAsking(true);
    try {
      await window.klein.accounts.prefer(provider, id, connection.id);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setAsking(false);
    }
  };
  return (
    <section className="account-group" aria-label={label}>
      <header>
        <BrandIcon brand={PROVIDER_BRANDS[provider]} size={16} />
        <h3>{label}</h3>
      </header>
      <ul className="account-rows" aria-label={`${label} accounts`}>
        {accounts.map((account) => {
          const status = standing(account, using, false, found!.switching, now);
          return (
            <li className="account-row" key={account.id}>
              <span className="account-who"><span className="account-name">{account.name}</span></span>
              <span className="account-status" data-state={status === "In use" ? "using" : undefined}>{status}</span>
              {!account.preferred && account.signedIn !== false && (
                <Button size="sm" aria-label={`Use ${account.name} on ${connection.label}`} disabled={asking} onClick={() => void use(account.id)}>Use</Button>
              )}
            </li>
          );
        })}
      </ul>
      {error !== undefined && <p className="account-error" role="alert">{error}</p>}
    </section>
  );
}

const NO_CONNECTIONS: readonly ConnectionInfo[] = [];

/** Settings → Accounts. `add` starts a sign-in for that provider once. */
export function AccountsSection({ agents, add, connections = NO_CONNECTIONS }: {
  agents: ProviderStatus[] | "failed" | null; add?: ProviderId | undefined; connections?: readonly ConnectionInfo[];
}) {
  const signIn = useSignIn();
  const [adding, setAdding] = useState(add);
  const [keyed, setKeyed] = useState<ProviderId[]>([]);
  const readKeyed = useCallback(async () => {
    const found = await Promise.all((["opencode", "pi"] as const).map(async (provider) =>
      ((await window.klein.accounts.list(provider)).length > 1 ? [provider] : [])));
    setKeyed(found.flat());
  }, []);
  useEffect(() => {
    void readKeyed().catch(() => undefined);
    return window.klein.accounts.subscribe((update) => { if (update.changed) void readKeyed().catch(() => undefined); });
  }, [readKeyed]);
  const clear = useCallback(() => setAdding(undefined), []);
  const installed = Array.isArray(agents) ? new Set(agents.filter((agent) => agent.installed).map((agent) => agent.provider)) : undefined;
  const shown = SIGN_IN_PROVIDERS.filter((provider) => installed === undefined || installed.has(provider));
  const missing = SIGN_IN_PROVIDERS.filter((provider) => !shown.includes(provider)).map((provider) => AGENT_SETUP[provider].account);
  return (
    <section className="settings-section accounts-section">
      <SwitchingRow />
      {agents !== null && [...shown, ...keyed].map((provider) => (
        <ProviderGroup key={provider} provider={provider} signIn={signIn} add={adding === provider} onAdded={clear} />
      ))}
      {missing.length > 0 && (
        <p className="account-missing">
          Not set up here: {missing.join(", ")}.{" "}
          <Button variant="link" onClick={() => window.dispatchEvent(new Event(SETUP_EVENT))}>Open setup</Button>
        </p>
      )}
      {connections.filter((connection) => connection.kind === "remote" && connection.status === "connected").flatMap((connection) =>
        SIGN_IN_PROVIDERS.map((provider) => <ElsewhereGroup key={`${connection.id} ${provider}`} provider={provider} connection={connection} />))}
      <Disclosure title="Use an API key or another profile" className="account-keys">
        <KeyForm />
      </Disclosure>
    </section>
  );
}

const PROFILE_VARIABLES: Partial<Record<ProviderId, string>> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", cursor: "GROK_HOME", pi: "PI_CODING_AGENT_DIR" };

/** Keys and profiles of the user's own. They stay in main; the page never gets them back. */
function KeyForm() {
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [modelProvider, setModelProvider] = useState("anthropic");
  const [custom, setCustom] = useState(false);
  const [environment, setEnvironment] = useState("");
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState<string>();
  // These read keys from a profile, which only an environment names.
  const profiled = provider === "pi" || provider === "codex";
  const byEnvironment = custom || profiled;
  const clear = () => {
    setKey("");
    setEnvironment("");
    setCustom(false);
    setAdded(false);
  };
  const credentials = (): Record<string, string> => {
    if (byEnvironment) {
      // Parser errors can include a part of the credential itself.
      try { return JSON.parse(environment) as Record<string, string>; }
      catch { throw new Error("Enter the variables as JSON."); }
    }
    const secret = key.trim();
    switch (provider) {
      case "claude": return { ANTHROPIC_API_KEY: secret };
      case "cursor": return { CURSOR_API_KEY: secret };
      case "antigravity": return { GEMINI_API_KEY: secret };
      default: return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { [modelProvider.trim()]: { options: { apiKey: secret } } } }) };
    }
  };
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    setAdded(false);
    try {
      await window.klein.accounts.add({ provider, name: name.trim(), env: credentials() });
      clear();
      setName("");
      setAdded(true);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="account-form"
      aria-label="Add an account with a key"
      aria-busy={busy}
      onSubmit={(event) => { event.preventDefault(); if (!busy) void submit(); }}
    >
      <label>Agent <SelectField value={provider} onChange={(event) => { setProvider(event.target.value as ProviderId); clear(); }}>
        {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((id) => <option key={id} value={id}>{PROVIDER_LABELS[id]}</option>)}
      </SelectField></label>
      <label>Label <TextField required maxLength={60} placeholder="Work" value={name} onChange={(event) => setName(event.target.value)} /></label>
      {!byEnvironment && provider === "opencode" && (
        <label>Model provider <TextField required placeholder="anthropic" value={modelProvider} onChange={(event) => setModelProvider(event.target.value)} /></label>
      )}
      {!byEnvironment && <label>API key <TextField autoComplete="off" required type="password" value={key} onChange={(event) => setKey(event.target.value)} /></label>}
      {!profiled && (
        <label className="account-form-check"><Checkbox checked={custom} onChange={(event) => { clear(); setCustom(event.target.checked); }} /> Set environment variables instead</label>
      )}
      {byEnvironment && (
        <label className="account-form-wide">Environment variables, as JSON
          <TextArea mono required rows={4} spellCheck={false} value={environment} onChange={(event) => setEnvironment(event.target.value)} placeholder={`{"${PROFILE_VARIABLES[provider] ?? "API_KEY"}": "…"}`} />
        </label>
      )}
      <div className="account-form-actions">
        <Button type="submit" disabled={busy || name.trim() === ""}>{busy ? "Adding…" : "Add"}</Button>
        {added && <span role="status">Added.</span>}
        {error !== undefined && <span className="account-error" role="alert">{error}</span>}
      </div>
    </form>
  );
}
