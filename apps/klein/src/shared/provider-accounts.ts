// Several accounts of one provider: a Claude account of your own and one from
// work. Klein goes on with the next one when one is used up.
import type { AccountSwitching, AddProviderAccount, ProviderAccount, ProviderAccountChange, ProviderAccountStatus, ProviderId, ProviderStatus } from "@klein-kit/core";

/** The account each agent's own command line tool is signed in with. */
export const OWN_ACCOUNT = "default";

/** The providers whose accounts Klein signs in to itself, in the browser. The others take a key. */
export const SIGN_IN_PROVIDERS = ["claude", "codex", "antigravity", "cursor"] as const satisfies readonly ProviderId[];

/** What most people call theirs; anything else can be typed. */
export const ACCOUNT_LABELS = ["Personal", "Work"];

/** A sign-in on its way. */
export interface AccountSignIn {
  provider: ProviderId;
  /** The account being signed in again; absent while a new one is added. */
  id?: string;
  status: "starting" | "browser" | "checking";
  /** The provider's sign-in page, for when the browser didn't open by itself. */
  url?: string;
}

export interface AccountsUpdate {
  /** Null once none is running. */
  signIn: AccountSignIn | null;
  /** The accounts themselves changed: look again. */
  changed?: boolean;
  /** Chats that run on this account from their next message on. */
  moved?: { sessionIds: readonly string[]; account: string };
}

/** The accounts as last seen, and what happens once one is used up. */
export interface AccountsStanding {
  accounts: ProviderAccountStatus[];
  switching: AccountSwitching;
}

export interface AccountsApi {
  /** Every account of a provider, its own sign-in first, and how each stands. Starts nothing and uses no quota. */
  list(provider: ProviderId): Promise<ProviderAccountStatus[]>;
  /**
   * The same at once, without asking who is signed in. With a connection, those
   * of that computer: none while it is out of reach or its Klein is too old.
   */
  standing(provider: ProviderId, connectionId?: string): Promise<AccountsStanding>;
  setSwitching(switching: AccountSwitching): Promise<void>;
  /** The account chats run on, but for those with one picked in them. */
  prefer(provider: ProviderId, id: string, connectionId?: string): Promise<void>;
  /** Signs in to one more account, or again to the one named. Resolves once it is usable; undefined when stopped. */
  signIn(provider: ProviderId, id?: string): Promise<ProviderAccountStatus | undefined>;
  signingIn(): Promise<AccountSignIn | null>;
  stop(): Promise<void>;
  /** One that uses a key, or a profile of the user's own. */
  add(input: AddProviderAccount): Promise<void>;
  change(provider: ProviderId, id: string, change: ProviderAccountChange): Promise<void>;
  remove(provider: ProviderId, id: string): Promise<void>;
  subscribe(listener: (update: AccountsUpdate) => void): () => void;
}

export const canSignIn = (provider: ProviderId): boolean => (SIGN_IN_PROVIDERS as readonly ProviderId[]).includes(provider);

/**
 * Added by a sign-in that was never finished. Nobody knows of it, so it isn't
 * shown, and the next try takes it over.
 */
export const isUnfinished = (account: ProviderAccount): boolean =>
  account.id !== OWN_ACCOUNT && !account.enabled && account.loginCommand !== undefined
  && account.email === undefined && account.label === undefined && /^Account \d+$/.test(account.name);

/** On, signed in as far as anyone knows, and not used up. */
export const isFree = (account: ProviderAccountStatus, now: number): boolean =>
  account.enabled && account.signedIn !== false && (account.limitedUntil ?? 0) <= now;

/** The one a new chat runs on: the preferred one, or while that is used up the next one, unless the user switches. */
export function accountInUse(accounts: readonly ProviderAccountStatus[], now: number, switching: AccountSwitching = "automatic"): ProviderAccountStatus | undefined {
  const preferred = accounts.find((account) => account.preferred === true);
  if (preferred !== undefined && (switching === "manual" || isFree(preferred, now))) return preferred;
  return accounts.find((account) => isFree(account, now));
}

/** Whether `agy login` exists here, which opens the browser by itself. Older ones sign in inside a terminal. */
export function antigravityHasLogin(status: Pick<ProviderStatus, "version">): boolean {
  const [major = 0, minor = 0] = (/\d+(?:\.\d+)+/.exec(status.version ?? "")?.[0] ?? "").split(".").map(Number);
  return major > 1 || (major === 1 && minor >= 6);
}
