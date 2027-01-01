// The two ways to put a chat away: snoozed, it comes back by itself; archived,
// it stays away until it is opened again or its agent has something to show.

const MINUTE = 60_000;

/** What Settings offers for a snooze. */
export const SNOOZE_CHOICES = [
  { value: "30m", label: "30 minutes", ms: 30 * MINUTE },
  { value: "1h", label: "1 hour", ms: 60 * MINUTE },
  { value: "3h", label: "3 hours", ms: 3 * 60 * MINUTE },
  { value: "8h", label: "8 hours", ms: 8 * 60 * MINUTE },
  { value: "1d", label: "1 day", ms: 24 * 60 * MINUTE },
  { value: "1w", label: "1 week", ms: 7 * 24 * 60 * MINUTE },
] as const;
export type SnoozeFor = typeof SNOOZE_CHOICES[number]["value"];

export function isSnoozeFor(value: unknown): value is SnoozeFor {
  return SNOOZE_CHOICES.some((choice) => choice.value === value);
}

export function snoozeChoice(value: SnoozeFor): typeof SNOOZE_CHOICES[number] {
  return SNOOZE_CHOICES.find((choice) => choice.value === value)!;
}

interface Archivable {
  id: string;
  startedBy?: string;
  archived?: boolean;
}

/** The archived chat this one is away with: the one it works for, else itself. */
export function archivedUnder<Chat extends Archivable>(chats: readonly Chat[], chat: Chat): Chat {
  return (chat.startedBy !== undefined && chats.find((entry) => entry.id === chat.startedBy && entry.archived)) || chat;
}

/** A chat and the ones it started: they are put away, brought back and deleted together. */
export function withSubthreadsOf<Chat extends Archivable>(chats: readonly Chat[], id: string): Chat[] {
  return chats.filter((chat) => chat.id === id || chat.startedBy === id);
}

/** Every chat that goes when a project is removed: its own, and what those started elsewhere. */
export function chatsOfProject<Chat extends Archivable & { projectId: string }>(chats: readonly Chat[], projectId: string): Chat[] {
  const own = new Set(chats.flatMap((chat) => (chat.projectId === projectId ? [chat.id] : [])));
  return chats.filter((chat) => own.has(chat.id) || (chat.startedBy !== undefined && own.has(chat.startedBy)));
}
