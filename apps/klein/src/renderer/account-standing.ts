// Each provider's accounts as last seen, for the places that only choose
// between them: the model picker, a chat that stopped at a limit, the setup.
// Starts no agent, so it can be asked whenever one of them shows.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ProviderAccountStatus, ProviderId } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID } from "../shared/ipc.js";
import { canSignIn, isUnfinished, type AccountsStanding } from "../shared/provider-accounts.js";
import { untilTime } from "./until-time.js";

/** By computer and provider: another computer's accounts are its own. */
type Key = `${string} ${ProviderId}`;
const keyOf = (provider: ProviderId, connectionId: string): Key => `${connectionId} ${provider}`;
const known = new Map<Key, AccountsStanding>();
const asked = new Map<Key, { provider: ProviderId; connectionId: string; turn: number }>();
const listeners = new Set<() => void>();
let off: (() => void) | undefined;

const notify = () => { for (const listener of listeners) listener(); };

/** Missing where a part of Klein is shown on its own. */
const bridge = () => (typeof window.klein.accounts?.standing === "function" ? window.klein.accounts : undefined);

async function load(provider: ProviderId, connectionId: string): Promise<void> {
  const api = bridge();
  if (api === undefined) return;
  const key = keyOf(provider, connectionId);
  const turn = (asked.get(key)?.turn ?? 0) + 1;
  asked.set(key, { provider, connectionId, turn });
  const standing = await (connectionId === LOCAL_CONNECTION_ID ? api.standing(provider) : api.standing(provider, connectionId));
  if (asked.get(key)?.turn !== turn) return;
  known.set(key, { ...standing, accounts: standing.accounts.filter((account) => !isUnfinished(account)) });
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  off ??= bridge()?.subscribe((update) => {
    if (update.changed) for (const { provider, connectionId } of asked.values()) void load(provider, connectionId).catch(() => undefined);
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    off?.();
    off = undefined;
    known.clear();
    asked.clear();
  };
}

const nothing = () => () => undefined;

interface StandingOptions {
  /** Undefined until it has been asked again since this showed. */
  anew?: boolean;
  /** The computer whose accounts they are; left out, this one. */
  connectionId?: string | undefined;
  /** Asks again whenever this changes: another computer doesn't say when its accounts do. */
  again?: unknown;
}

/** Undefined until known, and for no provider. */
export function useStanding(provider: ProviderId | undefined, { anew = false, connectionId = LOCAL_CONNECTION_ID, again }: StandingOptions = {}): AccountsStanding | undefined {
  const standing = useSyncExternalStore(provider !== undefined ? subscribe : nothing, () => (provider !== undefined ? known.get(keyOf(provider, connectionId)) : undefined), () => undefined);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (provider === undefined) return;
    let live = true;
    void load(provider, connectionId).then(() => { if (live) setFresh(true); }, () => undefined);
    return () => { live = false; };
  }, [provider, connectionId, again]);
  return anew && !fresh ? undefined : standing;
}

/** What keeps an account from being used now, in a few words. */
export function heldUp(account: ProviderAccountStatus, now: number): string | undefined {
  if (!account.enabled) return "Off";
  if (account.signedIn === false) return "Signed out";
  return account.limitedUntil !== undefined && account.limitedUntil > now ? `Used up until ${untilTime(account.limitedUntil, now)}` : undefined;
}

/** The first of these providers with more than one account here: from then on it matters what happens between them. */
export function useSeveralAccounts(providers: readonly ProviderId[]): ProviderId | undefined {
  useEffect(() => { for (const provider of providers) if (canSignIn(provider)) void load(provider, LOCAL_CONNECTION_ID).catch(() => undefined); }, [providers]);
  const several = () => providers.find((provider) => (known.get(keyOf(provider, LOCAL_CONNECTION_ID))?.accounts.length ?? 0) > 1);
  return useSyncExternalStore(subscribe, several, several);
}
