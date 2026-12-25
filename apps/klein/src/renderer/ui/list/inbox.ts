// The list as an inbox: what waits for the user, what came back from the
// agents, the user's own chats, and last what still runs. Order only;
// use-shelves says where each chat belongs.

import { attentionOf, isWaiting } from "../../attention.js";
import type { Tab } from "../../state.js";

/** The groups, top to bottom. Earlier is the rest of Chats, behind its own row. */
export const SECTIONS = ["needs", "done", "chats", "earlier", "working"] as const;
export type Sections = Record<typeof SECTIONS[number], Tab[]>;

type Named = (name: "Needs you" | "Ready to review" | "Pinned" | "Working" | "Active") => readonly Tab[];

/** `reading` is the reply on screen: it is no longer unread, and stays under Done. */
export function inboxSections(
  shelf: Named, at: (tab: Tab) => number, family: (tab: Tab) => readonly Tab[], reading?: string,
): Pick<Sections, "needs" | "done" | "working"> & { pinned: Tab[]; read: Tab[] } {
  const newest = (tabs: readonly Tab[]) => [...tabs].sort((a, b) => at(b) - at(a));
  const waits = (tab: Tab) => family(tab).some((item) => { const kind = attentionOf(item); return kind !== undefined && isWaiting(kind); });
  const asks = shelf("Needs you");
  const done = [...shelf("Ready to review")];
  const pinned: Tab[] = [];
  const working: Tab[] = [];
  for (const tab of [...shelf("Pinned"), ...shelf("Working")]) {
    // A pin or a child still running must not bury the parent's own reply.
    if (!tab.running && (tab.unread || tab.id === reading)) done.push(tab);
    // Pinned or not, a chat that runs has nothing to show yet.
    else if (tab.pinned && !family(tab).some((item) => item.running)) pinned.push(tab);
    else working.push(tab);
  }
  return {
    // Who has waited longest is first: that agent is standing still.
    needs: [...asks.filter(waits).sort((a, b) => at(a) - at(b)), ...newest(asks.filter((tab) => !waits(tab)))],
    done: newest(done),
    working,
    pinned,
    read: newest(shelf("Active")),
  };
}

/** Rows keep their group and place while the list is in use. What finishes meanwhile joins the end of
 * its group, except while the pointer is moving: then it waits, so that no row slips from under it. */
export function holdSections(rows: Sections, previous: Sections, moving: boolean): Sections {
  const live = new Map(SECTIONS.flatMap((name) => rows[name].map((tab) => [tab.id, { tab, name }] as const)));
  const held = Object.fromEntries(SECTIONS.map((name) => [name, previous[name].flatMap(({ id }) => {
    const now = live.get(id);
    if (!now || (name === "working" && now.name !== "working" && !moving)) return [];
    live.delete(id);
    return [now.tab];
  })])) as Sections;
  for (const { tab, name } of live.values()) held[name].push(tab);
  return held;
}

/**
 * Where to go from the chat on screen: down Needs you and around, then the same
 * in Done. A row whose own subthread waits stands for that subthread. Rows kept
 * in place though they were read, and results that went to another chat, are
 * nothing to go to.
 */
export function nextUp(sections: Sections, family: (tab: Tab) => readonly Tab[], activeTabId: string | undefined): Tab | undefined {
  const after = (rows: readonly Tab[]) => {
    const at = rows.findIndex((tab) => family(tab).some((item) => item.id === activeTabId));
    return [...rows.slice(at + 1), ...rows.slice(0, at + 1)];
  };
  const waits = (tab: Tab) => { const kind = attentionOf(tab); return kind !== undefined && isWaiting(kind); };
  const failed = (tab: Tab) => attentionOf(tab) === "failed";
  for (const row of after(sections.needs)) {
    const others = family(row).filter((tab) => tab.id !== activeTabId);
    const target = others.find(waits) ?? others.find(failed);
    if (target) return target;
  }
  return after(sections.done).find((tab) => tab.id !== activeTabId && attentionOf(tab) !== undefined);
}
