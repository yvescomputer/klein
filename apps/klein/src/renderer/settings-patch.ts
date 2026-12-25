// Partial settings changes, as the renderer queues them for main's
// settings:patch: the nested objects main deep-merges (backdrop, pet,
// computer) travel as just the fields that changed, so two edits to different
// fields of one never undo each other.

import type { Settings } from "../shared/ipc.js";

/** The settings objects main merges field by field. */
const NESTED = ["backdrop", "pet", "computer"] as const;
type Nested = (typeof NESTED)[number];

export type SettingsPatch = Partial<Omit<Settings, Nested>> & { [K in Nested]?: Partial<Settings[K]> };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `base` with `patch` applied; nested objects merge their fields. */
export function mergeSettingsPatch<T extends SettingsPatch>(base: T, patch: SettingsPatch): T {
  const next: Record<string, unknown> = { ...base, ...patch };
  for (const key of NESTED) {
    const incoming = patch[key];
    const current = (base as Record<string, unknown>)[key];
    if (isObject(incoming) && isObject(current)) next[key] = { ...current, ...incoming };
  }
  return next as T;
}

/** Only the fields of `next` that differ from `previous`: what changing a nested object actually changed. */
export function changedFields<T extends object>(previous: T, next: T): Partial<T> {
  const delta: Partial<T> = {};
  for (const key of Object.keys(next) as (keyof T)[]) if (!Object.is(previous[key], next[key])) delta[key] = next[key];
  return delta;
}

/**
 * Just what `patch` changes in `base`: a whole nested object (Settings hands
 * the pet or computer settings over entire) shrinks to the fields that moved,
 * and is dropped when none did.
 */
export function patchDelta(base: Settings, patch: SettingsPatch): SettingsPatch {
  const delta: Record<string, unknown> = { ...patch };
  for (const key of NESTED) {
    const incoming = patch[key];
    if (!isObject(incoming)) continue;
    const changed = changedFields(base[key] as unknown as Record<string, unknown>, incoming);
    if (Object.keys(changed).length === 0) delete delta[key];
    else delta[key] = changed;
  }
  return delta as SettingsPatch;
}

function isEmpty(patch: SettingsPatch): boolean {
  return Object.keys(patch).length === 0;
}

export interface SettingsFlusher {
  /** Adds changes to send with the next flush. */
  queue(patch: SettingsPatch): void;
  /**
   * Sends what's queued. One save at a time: what was queued is claimed at
   * once, so a second flush while one is out never sends it again; it waits,
   * then sends whatever came in meanwhile. A failed save puts its changes
   * back, under any newer ones.
   */
  flush(): Promise<void>;
  /** Everything not saved yet, the save in flight included: what main's settings don't show. */
  unsaved(): SettingsPatch;
}

export function createSettingsFlusher({
  send,
  onSaved,
}: {
  /** settings:patch: merges into main's latest settings and returns them. */
  send: (patch: SettingsPatch) => Promise<Settings>;
  /** A save went through; `unsaved()` is what's still to come on top of it. */
  onSaved: (saved: Settings) => void;
}): SettingsFlusher {
  let pending: SettingsPatch = {};
  let carried: SettingsPatch | null = null;
  let running: Promise<void> | null = null;
  const flusher: SettingsFlusher = {
    queue(patch) {
      pending = mergeSettingsPatch(pending, patch);
    },
    flush() {
      if (running !== null) return running.catch(() => undefined).then(() => flusher.flush());
      if (isEmpty(pending)) return Promise.resolve();
      const sending = pending;
      carried = sending;
      pending = {};
      running = send(sending).then(
        (saved) => {
          carried = null;
          running = null;
          onSaved(saved);
        },
        (error: unknown) => {
          carried = null;
          running = null;
          pending = mergeSettingsPatch(sending, pending);
          throw error;
        },
      );
      return running;
    },
    unsaved() {
      return carried === null ? pending : mergeSettingsPatch(carried, pending);
    },
  };
  return flusher;
}
