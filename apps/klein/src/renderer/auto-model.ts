import { useSyncExternalStore } from "react";
import type { AutoModelState } from "../shared/ipc.js";

/** What to say on a request while the model that decides in Auto chats isn't here. */
export function autoModelNote(model: AutoModelState): string | undefined {
  if (model.state === "downloading") return `Auto asks about everything until its model is downloaded: ${model.percent}% of 552 MB.`;
  if (model.state === "failed") return "Auto asks about everything: its model couldn’t be downloaded. Klein tries again with a later request.";
  return undefined;
}

let current: AutoModelState = { state: "ready" };
const listeners = new Set<() => void>();
let started = false;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) {
    started = true;
    let heard = false;
    const set = (state: AutoModelState) => {
      current = state;
      for (const tell of listeners) tell();
    };
    window.klein.onAutoModelState((state) => {
      heard = true;
      set(state);
    });
    // Anything heard meanwhile is newer than this answer.
    void window.klein.autoModelState().then((state) => { if (!heard) set(state); }, () => undefined);
  }
  return () => listeners.delete(listener);
}

/** The note for an Auto chat's requests, while there is one. */
export function useAutoNote(): string | undefined {
  return autoModelNote(useSyncExternalStore(subscribe, () => current));
}
