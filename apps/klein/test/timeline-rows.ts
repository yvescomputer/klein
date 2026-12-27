import { applySteps, STALE_TIMELINE, type TimelineChange } from "../src/shared/timeline-rows.js";

/** Saved timelines in memory, one row per item, as the database keeps them. */
export class Rows {
  readonly chats = new Map<string, Array<{ row: number; item: unknown }>>();
  #next = 1;

  change(chatId: string, { after, rows }: TimelineChange): number[] {
    const saved = this.chats.get(chatId) ?? [];
    const from = after === undefined ? 0 : saved.findIndex((entry) => entry.row === after) + 1;
    if (after !== undefined && from === 0) throw new Error(STALE_TIMELINE);
    const old = (row: number) => {
      const found = saved.slice(from).find((entry) => entry.row === row);
      if (found === undefined) throw new Error(STALE_TIMELINE);
      return found.item;
    };
    let last = after ?? 0;
    const added = rows.map((entry) => {
      const was = typeof entry === "number" ? entry : "row" in entry ? entry.row : 0;
      const item = typeof entry === "number" ? old(entry) : "item" in entry ? entry.item : applySteps(old(entry.row), entry.change);
      last = was > last ? was : (this.#next += 1);
      this.#next = Math.max(this.#next, last);
      return { row: last, item };
    });
    this.chats.set(chatId, [...saved.slice(0, from), ...added]);
    return added.map((entry) => entry.row);
  }

  items(chatId: string): unknown[] {
    return (this.chats.get(chatId) ?? []).map((entry) => entry.item);
  }
}
