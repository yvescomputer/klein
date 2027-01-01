import type { ProviderId } from "@klein-kit/core";

/** Opens Settings → Accounts, for whoever has no route to the app's state. */
export const ACCOUNTS_EVENT = "klein:accounts";

/** With a provider, it starts adding an account there. */
export function openAccounts(add?: ProviderId): void {
  window.dispatchEvent(new CustomEvent(ACCOUNTS_EVENT, { detail: add }));
}
