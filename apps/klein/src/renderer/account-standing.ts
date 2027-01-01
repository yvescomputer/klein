// Each provider's accounts as last seen, for the places that only choose
// between them: the model picker, a chat that stopped at a limit, the setup.
// Starts no agent, so it can be asked whenever one of them shows.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ProviderAccountStatus, ProviderId } from "@klein-kit/core";
import { canSignIn, isUnfinished, type AccountsStanding } from "../shared/provider-accounts.js";
import { untilTime } from "./until-time.js";

const known = new Map<ProviderId, AccountsStanding>();
const asked = new Map<ProviderId, number>();
const listeners = new Set<() => void>();
let off: (() => void) | undefined;

const notify = () => { for (const listener of listeners) listener(); };

/** Missing where a part of Klein is shown on its own. */
const bridge = () => (typeof window.klein.accounts?.standing === "function" ? window.klein.accounts : undefined);

async function load(provider: ProviderId): Promise<void> {
  const api = bridge();
  if (api === undefined) return;
  const turn = (asked.get(provider) ?? 0) + 1;
  asked.set(provider, turn);
  const standing = await api.standing(provider);
  if (asked.get(provider) !== turn) return;
  known.set(provider, { ...standing, accounts: standing.accounts.filter((account) => !isUnfinished(account)) });
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  off ??= bridge()?.subscribe((update) => {
    if (update.changed) for (const provider of asked.keys()) void load(provider).catch(() => undefined);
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

/** Undefined until known, and for no provider. With `anew`, until it has been asked again since this showed. */
export function useStanding(provider: ProviderId | undefined, { anew = false }: { anew?: boolean } = {}): AccountsStanding | undefined {
  const standing = useSyncExternalStore(provider !== undefined ? subscribe : nothing, () => (provider !== undefined ? known.get(provider) : undefined), () => undefined);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (provider === undefined) return;
    let live = true;
    void load(provider).then(() => { if (live) setFresh(true); }, () => undefined);
    return () => { live = false; };
  }, [provider]);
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
  useEffect(() => { for (const provider of providers) if (canSignIn(provider)) void load(provider).catch(() => undefined); }, [providers]);
  const several = () => providers.find((provider) => (known.get(provider)?.accounts.length ?? 0) > 1);
  return useSyncExternalStore(subscribe, several, several);
}
