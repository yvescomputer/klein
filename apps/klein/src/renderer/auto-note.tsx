import { useSyncExternalStore } from "react";
import type { AutoModelState } from "../shared/ipc.js";

/** What to say on a request while the model that decides in Auto chats isn't here. */
export function autoModelNote(model: AutoModelState): string | undefined {
  if (model.state === "downloading") return `Auto asks about everything until its model is downloaded: ${model.percent}% of 578 MB.`;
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

/** Why an Auto chat asks about this request, while that is because its model isn't here. */
export function AutoNote() {
  const note = autoModelNote(useSyncExternalStore(subscribe, () => current));
  return note === undefined ? null : <div className="ask-note">{note}</div>;
}
