import { createPortal } from "react-dom";
import { ConfirmDialog } from "./menu.js";
import { useEffect, useRef, useState } from "react";
import type { ProviderAccount, ProviderId } from "@klein-kit/core";
import { Button, Checkbox, SelectField, TextArea, TextField } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { PROVIDER_LABELS } from "./state.js";

/** Account credentials stay in main; the page only receives names and login instructions. */
export function ProviderAccounts({ onChange }: { onChange: () => void }) {
  const [accounts, setAccounts] = useState<ProviderAccount[]>([]);
  const [provider, setProvider] = useState<ProviderId>("claude");
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [modelProvider, setModelProvider] = useState("anthropic");
  const [advanced, setAdvanced] = useState(false);
  const [environment, setEnvironment] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ProviderAccount>();
  const [notice, setNotice] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const clearCredentials = () => {
    setKey("");
    setEnvironment("{}");
    setAdvanced(false);
  };
  const closeForm = () => {
    clearCredentials();
    setName("");
    setError(undefined);
    setAdding(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const refresh = () => window.klein.listProviderAccounts().then(setAccounts);
  useEffect(() => { void refresh().catch((failure: unknown) => setError(String(failure))); }, []);
  const change = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setNotice("");
    setError(undefined);
    try { await work(); await refresh(); onChange(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const usesKey = provider === "cursor" || provider === "antigravity" || provider === "opencode";
  return <div className="provider-accounts">
    <div className="usage-account-head">
      <h3>Provider accounts</h3>
      <Button
        size="sm"
        ref={trigger}
        aria-expanded={adding}
        disabled={busy}
        onClick={() => adding ? closeForm() : setAdding(true)}>{adding ? "Cancel" : "Add account"}</Button>
    </div>
    <p className="settings-blurb">When your default CLI login reaches its limit, Klein switches to the next enabled account. Changes apply to new and reopened chats.</p>
    {accounts.map((account) => <div className="usage-account-row" key={account.id}>
      <div className="usage-account-head">
        <label><Checkbox checked={account.enabled} disabled={busy} onChange={(event) => void change(() => window.klein.updateProviderAccount(account.id, event.target.checked))} /> {account.name} <span className="usage-meter-detail"><span className="fact-dot">· </span>{PROVIDER_LABELS[account.provider]}</span></label>
        <Button
          size="sm"
          variant="danger-ghost"
          aria-haspopup="dialog"
          aria-label={`Remove ${account.name}`}
          disabled={busy} onClick={() => setRemoving(account)}>Remove</Button>
      </div>
      {account.loginCommand && <div className="usage-account-login">
        <p className="usage-note">Run in a terminal{account.provider === "pi" ? ", then use /login" : ""} to sign in.</p>
        <code>{account.loginCommand}</code>
        <CopyButton
          size="sm"
          appearance="text"
          label="Copy command"
          aria-label={`Copy command for ${account.name}`}
          text={account.loginCommand} onResult={(ok) => setNotice(ok ? "Sign-in command copied." : "Couldn’t copy. Select the command and copy it manually.")} />
      </div>}
    </div>)}
    {removing && createPortal(
      <ConfirmDialog
        title={`Remove ${removing.name} from Klein?`}
        body="New chats won’t use this account. Its CLI profile and transcripts stay here."
        danger
        confirmLabel="Remove account"
        onClose={() => setRemoving(undefined)}
        onConfirm={() => void change(() => window.klein.removeProviderAccount(removing.id))}
      />,
      document.body,
    )}
    {notice && <p className="usage-note" role="status">{notice}</p>}
    {adding && <form className="usage-account-form" aria-label="Add provider account" aria-busy={busy}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!busy) closeForm();
        }
      }} onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      void change(async () => {
        let env: Record<string, string> | undefined;
        if (advanced) {
          // Parser errors can include a substring of the credential itself.
          try { env = JSON.parse(environment) as Record<string, string>; }
          catch { throw new Error("Enter valid JSON for the credential environment."); }
        } else if (usesKey && !key.trim()) {
          throw new Error("Enter an API key.");
        } else if (provider === "cursor") env = { CURSOR_API_KEY: key.trim() };
        else if (provider === "antigravity") env = { GEMINI_API_KEY: key.trim() };
        else if (provider === "opencode") env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { [modelProvider.trim()]: { options: { apiKey: key.trim() } } } }) };
        await window.klein.addProviderAccount({ provider, name, ...(env ? { env } : {}) });
        closeForm();
      });
    }}>
      <label>Provider <SelectField autoFocus value={provider} onChange={(event) => { setProvider(event.target.value as ProviderId); clearCredentials(); }}>
        {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((id) => <option key={id} value={id}>{PROVIDER_LABELS[id]}</option>)}
      </SelectField></label>
      <label>Account name <TextField required maxLength={100} placeholder="Work account" value={name} onChange={(event) => setName(event.target.value)} /></label>
      {!advanced && usesKey && <>
        {provider === "opencode" && <label>Model provider <TextField required placeholder="anthropic" value={modelProvider} onChange={(event) => setModelProvider(event.target.value)} /></label>}
        <label>API key <TextField autoComplete="off" required type="password" value={key} onChange={(event) => setKey(event.target.value)} /></label>
        <p className="usage-note">{provider === "antigravity" ? "Use a Gemini API key. Antigravity can’t isolate Google subscription logins." : provider === "opencode" ? "Use your model provider’s key. For subscriptions, select Use credential environment." : "Create a key in Cursor’s dashboard. Plan meters are unavailable with API keys."}</p>
      </>}
      {!advanced && !usesKey && <p className="usage-note">Creates a separate CLI profile. Run the sign-in command after adding it.</p>}
      <label><Checkbox checked={advanced} onChange={(event) => {
        clearCredentials();
        setAdvanced(event.target.checked);
      }} /> Use credential environment</label>
      {advanced && <label>Environment variables (JSON)
        <TextArea mono rows={5} spellCheck={false} value={environment} onChange={(event) => setEnvironment(event.target.value)} placeholder={'{"CLAUDE_CONFIG_DIR":"/absolute/path/to/profile"}'} />
        <span className="usage-note">Use provider credentials or an absolute path to a CLI profile.</span>
      </label>}
      <Button variant="primary" disabled={busy || !name.trim()} type="submit">{busy ? "Adding…" : "Add account"}</Button>
    </form>}
    {error && <p className="usage-error" role="alert">{error}</p>}
  </div>;
}
