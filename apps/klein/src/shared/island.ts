// The island: Klein's own notifications, a small pill that rises from the
// bottom of the screen when a chat in the background needs the user or is
// done. main/island.ts owns its window; island/island.ts draws it.

import type { NotifyKind, NotifyRequest } from "./ipc.js";

export type { NotifyKind };

/** A button on the island. `open` brings up the chat; allow/deny answer an approval in place. */
export type IslandActionId = "open" | "allow" | "deny";

export interface IslandAction {
  id: IslandActionId;
  label: string;
  primary?: boolean;
}

export interface IslandToast {
  id: string;
  kind: NotifyKind;
  title: string;
  body: string;
  /** The chat's pet as a data: URL; Klein's face without one. */
  icon?: string;
  actions: IslandAction[];
  /** Stays up until answered or withdrawn: the chat is blocked on the user. */
  sticky: boolean;
}

/** What the island's page may call (island-preload.ts). */
export interface IslandBridge {
  onShow: (listener: (toast: IslandToast) => void) => void;
  onWithdraw: (listener: (id: string) => void) => void;
  action: (id: string, action: IslandActionId) => void;
  /** Whether the pointer is over a toast: the window takes clicks only then. */
  interactive: (value: boolean) => void;
  /** Where the pills are, every frame they move: x, y, width, height, radius, alpha each (the blur under them). */
  shapes: (shapes: number[]) => void;
  /** Every toast is gone; `last` is the newest id the page has seen. */
  empty: (last: string) => void;
}

/** A request's kind, for callers from before kinds. */
export function notifyKind(request: NotifyRequest): NotifyKind {
  if (request.kind !== undefined) return request.kind;
  return request.urgency === "critical" ? "approval" : "done";
}

/**
 * The island for a notification. `answerable` says Klein can answer its
 * approval here (a plain allow/deny on a running chat); otherwise the
 * island only offers to open the chat, where the full card is.
 */
export function islandToast(request: NotifyRequest, id: string, answerable: boolean, icon?: string): IslandToast {
  const kind = notifyKind(request);
  const waits = kind === "approval" || kind === "question";
  const actions: IslandAction[] =
    kind === "approval" && answerable
      ? [
          { id: "deny", label: "Deny" },
          { id: "allow", label: "Allow", primary: true },
        ]
      : [{ id: "open", label: kind === "question" ? "Reply" : kind === "approval" ? "Review" : "Open", primary: waits }];
  return {
    id,
    kind,
    title: oneLine(request.title, 80) || "Klein",
    body: oneLine(request.body, 140),
    ...(icon !== undefined ? { icon } : {}),
    actions,
    sticky: waits,
  };
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
