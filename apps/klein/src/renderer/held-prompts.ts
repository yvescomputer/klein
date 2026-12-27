/**
 * Messages sent to a chat whose agent isn't running yet: it is waking, or its
 * last start failed. They wait in the chat's queue, in sight, and go out in
 * order once the agent is up. If it can't start they go back to the composer.
 */
import type { PromptInput } from "../shared/ipc.js";
import type { PaneSnapshot } from "./closed-tabs.js";
import { referenceItem, withContextItem, type ComposerContextItem } from "./composer-context.js";
import type { Prefill, QueuedPrompt, Tab } from "./state.js";

/** A stored chat without an agent: it can be typed in, and what is sent waits for the agent. A handoff has its own way in. */
export function awaitsAgent(tab: Tab): boolean {
  return tab.status === "cold" || tab.status === "error" || (tab.status === "starting" && tab.handoff === undefined);
}

export function isUnsent(prompt: QueuedPrompt): boolean {
  return prompt.unsent !== undefined;
}

/** Whether a message sent now waits: there is no agent yet, or earlier ones are still on their way to it. */
export function mustHold(tab: Tab): boolean {
  return awaitsAgent(tab) || tab.queue.some(isUnsent);
}

export function holdPrompt(tab: Tab, turnId: string, input: PromptInput, steer = false): Tab {
  return {
    ...tab,
    queue: [...tab.queue, {
      turnId,
      text: input.shown ?? input.text,
      attachments: input.attachments,
      ...(input.references !== undefined && input.references.length > 0 ? { references: input.references } : {}),
      ...(input.from !== undefined ? { from: input.from } : {}),
      unsent: { input, ...(steer ? { steer } : {}) },
    }],
  };
}

type Unsent = Pick<Prefill, "text" | "attachments" | "references">;

/** Messages that never went out, back in the composer ahead of anything typed since, without moving the caret. */
export function handBack(tab: Tab, unsent: readonly Unsent[], nonce: number): Tab {
  if (unsent.length === 0) return tab;
  const all: readonly Unsent[] = tab.prefill !== undefined ? [tab.prefill, ...unsent] : unsent;
  const attachments = all.flatMap((entry) => entry.attachments ?? []);
  const references = all.flatMap((entry) => entry.references ?? []);
  return {
    ...tab,
    prefill: {
      text: all.map((entry) => entry.text).filter((text) => text !== "").join("\n\n"),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(references.length > 0 ? { references } : {}),
      ...(tab.prefill === undefined || tab.prefill.quiet === true ? { quiet: true } : {}),
      nonce,
    },
  };
}

export function handBackHeld(tab: Tab, nonce: number): Tab {
  return handBack({ ...tab, queue: tab.queue.filter((entry) => !isUnsent(entry)) }, tab.queue.filter(isUnsent), nonce);
}

/**
 * Send what a chat held, one after the other, now that its agent is up. Each
 * leaves the queue as it goes, so none goes twice and one taken back meanwhile
 * doesn't go at all. One that fails returns to the composer with those after it.
 */
export async function releaseHeld(chat: {
  read: () => Tab | undefined;
  amend: (update: (tab: Tab) => Tab) => void;
  send: (input: PromptInput, options: { started: Tab; steer: boolean }) => Promise<unknown>;
  failed: (error: unknown) => void;
}): Promise<void> {
  for (let first = true; ; first = false) {
    const tab = chat.read();
    const next = tab?.queue.find(isUnsent);
    if (tab === undefined || next?.unsent === undefined || tab.status !== "live") return;
    const nonce = Date.now();
    if (tab.ended || tab.sessionId === undefined) {
      chat.amend((current) => handBackHeld(current, nonce));
      return;
    }
    chat.amend((current) => ({ ...current, queue: current.queue.filter((entry) => entry.turnId !== next.turnId) }));
    try {
      // The ones after the first wait behind its turn, whether or not it has been heard of yet.
      await chat.send(next.unsent.input, { started: first ? tab : { ...tab, running: true }, steer: next.unsent.steer === true });
    } catch (error) {
      chat.amend((current) => handBackHeld({ ...current, queue: [next, ...current.queue] }, nonce));
      chat.failed(error);
      return;
    }
  }
}

/** What a chat's pane holds with the messages that haven't left yet: closed or quit now, they are still its draft. */
export function withUnsent(snapshot: PaneSnapshot | undefined, tab: Tab): PaneSnapshot | undefined {
  const { prefill } = handBackHeld(tab, 0);
  if (snapshot === undefined || prefill === undefined) return snapshot;
  const references = prefill.references ?? [];
  let context: ComposerContextItem[] = [];
  for (const reference of references) context = withContextItem(context, referenceItem(reference));
  for (const attachment of prefill.attachments ?? []) context = withContextItem(context, { kind: "attachment", attachment });
  for (const { id: _id, ...item } of snapshot.context ?? []) context = withContextItem(context, item);
  return {
    ...snapshot,
    draft: [prefill.text, snapshot.draft].filter((text) => text.trim() !== "").join("\n\n"),
    references: [...references, ...snapshot.references],
    context,
  };
}
