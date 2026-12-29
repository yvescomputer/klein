import type { TranscriptMessage } from "../shared/ipc.js";

/*
 * What the user themselves said in a chat: the words that can allow a step
 * without another card (allowed_by in Klein Computer, and what the
 * Auto model reads next to a request). Messages other threads or Klein sent are left out,
 * and so are quoted replies: an agent wrote those. A thread an agent started
 * works on what the user asked for in the chat it came from, so that chat's
 * words count there too.
 */

interface Chat {
  transcript: readonly TranscriptMessage[];
  startedBy?: string;
  spawnedFrom?: string;
}

/** Answers kept per chat. They aren't in the transcript, and are gone after a restart: a card then asks again. */
const MAX_ANSWERS = 100;

export class UserWords {
  readonly #chat: (id: string) => Chat | undefined;
  readonly #answers = new Map<string, string[]>();

  constructor(chat: (id: string) => Chat | undefined) {
    this.#chat = chat;
  }

  /** What the user picked or typed when the agent asked them something. */
  answered(chatId: string, answers: Readonly<Record<string, readonly string[]>>): void {
    const kept = this.#answers.get(chatId) ?? [];
    kept.push(...Object.values(answers).flat().filter((answer) => answer.trim() !== ""));
    this.#answers.set(chatId, kept.slice(-MAX_ANSWERS));
  }

  forget(chatId: string): void {
    this.#answers.delete(chatId);
  }

  /** Oldest chat first; within a chat its messages, then its answers. */
  in(chatId: string): string[] {
    const said: string[][] = [];
    const seen = new Set<string>();
    for (let id: string | undefined = chatId; id !== undefined && !seen.has(id); ) {
      seen.add(id);
      const chat = this.#chat(id);
      said.unshift([
        ...(chat?.transcript ?? []).flatMap((message) =>
          message.role === "user" && message.from === undefined && message.text.trim() !== "" ? [message.text] : []),
        ...(this.#answers.get(id) ?? []),
      ]);
      id = chat?.startedBy ?? chat?.spawnedFrom;
    }
    return said.flat();
  }
}
