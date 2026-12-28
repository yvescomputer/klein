import { createContext, useContext, useEffect, useRef } from "react";

/** Reveal ids: what a disclosure in the thread answers to when a match inside it should be shown. */
export const revealId = {
  turn: (userId: string) => `turn:${userId}`,
  group: (groupId: string) => `group:${groupId}`,
  tool: (toolId: string) => `tool:${toolId}`,
  thought: (id: string) => `thought:${id}`,
  agent: (id: string) => `agent:${id}`,
  /** A turn's file summary. */
  changes: (id: string) => `changes:${id}`,
  /** One file's diff in that card. */
  changeFile: (id: string, path: string) => `changes:${id}:${path}`,
  /** A diff drawn a stretch at a time; find draws on to a match past the stretch. */
  diff: (segmentId: string) => `diff:${segmentId}`,
  /** Text folded to its first lines; find opens it only when the match is in the folded part. */
  fold: (id: string) => `fold:${id}`,
  /** An error's own words, behind the line that says what went wrong. */
  details: (id: string) => `details:${id}`,
};

/** A match find wants on screen: the disclosures around it, and where it is. */
export interface RevealRequest {
  /** Reveal ids (see `revealId`) of every disclosure the match sits behind, outermost first. */
  chain: readonly string[];
  /** The segment the match is in. */
  segment: string;
  /** The match's offset in that segment's text. */
  start: number;
  /** How long the match is. */
  length: number;
}

type RevealListener = (request: RevealRequest) => void;

/**
 * Carries find's "show this match" to the disclosures in the way. Only the
 * rows named in a request hear it, so stepping through matches in a long
 * chat doesn't render every row. A disclosure that mounts while a request is
 * out (inside one that just opened) hears it on mount.
 */
export class RevealBus {
  private listeners = new Map<string, Set<RevealListener>>();
  private anyListeners = new Set<RevealListener>();
  private pending: RevealRequest | null = null;

  reveal(request: RevealRequest): void {
    this.pending = request;
    for (const listener of this.anyListeners) listener(request);
    for (const id of request.chain) for (const listener of this.listeners.get(id) ?? []) listener(request);
  }

  /** Subscribe to every reveal request (used by virtualized lists to mount target turns). */
  onReveal(listener: RevealListener): () => void {
    this.anyListeners.add(listener);
    if (this.pending !== null) listener(this.pending);
    return () => {
      this.anyListeners.delete(listener);
    };
  }

  /** The match is on screen: nothing mounting later should open for it. */
  settle(): void {
    this.pending = null;
  }

  listen(id: string, listener: RevealListener): () => void {
    let set = this.listeners.get(id);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    if (this.pending?.chain.includes(id) === true) listener(this.pending);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(id);
    };
  }
}

/** The chat's reveal bus; absent outside a chat (a workflow's steps), where nothing searches. */
export const RevealContext = createContext<RevealBus | null>(null);

/** Brings one call's row into view from elsewhere in the chat: the folds it sits behind, and its id. */
export const ShowCallContext = createContext<((chain: readonly string[], id: string) => void) | undefined>(undefined);

/** Open this disclosure when find shows a match behind it. `id` undefined opts out. */
export function useReveal(id: string | undefined, onReveal: (request: RevealRequest) => void): void {
  const bus = useContext(RevealContext);
  const handler = useRef(onReveal);
  handler.current = onReveal;
  useEffect(() => {
    if (bus === null || id === undefined) return undefined;
    return bus.listen(id, (request) => handler.current(request));
  }, [bus, id]);
}
