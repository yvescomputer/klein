import type { AgentEvent } from "@klein-kit/core";
import type { EventEnvelope } from "../shared/ipc.js";
import { unseen } from "../shared/unseen-events.js";

/** Target cadence for active-tab streamed text/reasoning/tool output updates (~30 Hz). */
export const STREAM_CADENCE_MS = 33;

interface BufferedEntry {
  envelope: EventEnvelope;
  /** True once `envelope` and `envelope.event` are private copies safe to mutate in place. */
  owned: boolean;
}

function coalesceInto(entries: BufferedEntry[], incoming: EventEnvelope): void {
  const prev = entries[entries.length - 1];
  if (prev !== undefined && incoming.input === undefined && prev.envelope.input === undefined && prev.envelope.sessionId === incoming.sessionId) {
    const prevEv = prev.envelope.event;
    const nextEv = incoming.event;
    if (
      (nextEv.type === "message.delta" || nextEv.type === "reasoning.delta") &&
      prevEv.type === nextEv.type &&
      prevEv.subagentId === nextEv.subagentId &&
      prevEv.turnId === nextEv.turnId
    ) {
      if (prev.owned) {
        (prevEv as { text: string }).text += nextEv.text;
      } else {
        prev.envelope = {
          ...prev.envelope,
          event: { ...prevEv, text: prevEv.text + nextEv.text } as AgentEvent,
        };
        prev.owned = true;
      }
      return;
    }
    if (
      nextEv.type === "tool.output" &&
      prevEv.type === "tool.output" &&
      prevEv.toolId === nextEv.toolId &&
      prevEv.subagentId === nextEv.subagentId &&
      prevEv.turnId === nextEv.turnId
    ) {
      if (prev.owned) {
        (prevEv as { chunk: string }).chunk += nextEv.chunk;
      } else {
        prev.envelope = {
          ...prev.envelope,
          event: { ...prevEv, chunk: prevEv.chunk + nextEv.chunk },
        };
        prev.owned = true;
      }
      return;
    }
  }
  entries.push({ envelope: incoming, owned: false });
}

export interface SessionStreamSchedulerOptions {
  isStreamed: (type: AgentEvent["type"]) => boolean;
  maxQueued: number;
  cadenceMs?: number;
  lookupTabId: (sessionId: string) => string | undefined;
  getActiveTabId: () => string | undefined;
  onUnknown: (envelope: EventEnvelope) => void;
  onFold: (events: EventEnvelope[]) => void;
  onImmediateEffects: (refresh: boolean, toNotify: { sessionId: string; event: AgentEvent }[]) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

export interface SessionStreamScheduler {
  push: (batch: readonly EventEnvelope[]) => void;
  flushSession: (sessionId: string) => void;
  flushAll: () => void;
  dispose: () => void;
}

/**
 * Schedules session event folding into React state:
 * - First token of an active tab's turn (and every non-streamed event) folds synchronously at 0 ms.
 * - Subsequent streamed deltas for the active tab coalesce and fold at a steady cadence (~30 Hz),
 *   avoiding 60–240 Hz full-App re-renders on high-refresh displays.
 * - Pure streamed deltas (`message.delta`, `reasoning.delta`, `tool.output`) for background tabs
 *   coalesce in memory without triggering React renders until the tab is selected, a non-streamed
 *   event arrives for that session, or a flush/snapshot/close occurs.
 */
export function createSessionStreamScheduler(options: SessionStreamSchedulerOptions): SessionStreamScheduler {
  const {
    isStreamed,
    maxQueued,
    cadenceMs = STREAM_CADENCE_MS,
    lookupTabId,
    getActiveTabId,
    onUnknown,
    onFold,
    onImmediateEffects,
    now = () => performance.now(),
    setTimer = (fn, ms) => window.setTimeout(fn, ms),
    clearTimer = (id) => window.clearTimeout(id),
  } = options;

  let waiting: BufferedEntry[] = [];
  let queuedCount = 0;
  let timer: number | undefined;
  let lastFoldAt = -Infinity;
  const bgWaiting = new Map<string, BufferedEntry[]>();
  const seenFirstMessageDelta = new Set<string>();
  const seenFirstReasoningDelta = new Set<string>();

  const drainBgInto = (sessionId: string, target: BufferedEntry[]) => {
    const held = bgWaiting.get(sessionId);
    if (held === undefined) return;
    bgWaiting.delete(sessionId);
    for (let i = 0; i < held.length; i += 1) {
      coalesceInto(target, held[i]!.envelope);
    }
  };

  const foldWaiting = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
    if (waiting.length === 0) return;
    const entries = waiting;
    waiting = [];
    queuedCount = 0;
    lastFoldAt = now();
    onFold(entries.map((entry) => entry.envelope));
  };

  const flushSession = (sessionId: string) => {
    // Whatever still waits on the timer is older than what was held, and may be
    // this session's own words from when its chat was last in front.
    drainBgInto(sessionId, waiting);
    foldWaiting();
  };

  const flushAll = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
    if (waiting.length === 0 && bgWaiting.size === 0) return;
    const out: EventEnvelope[] = [];
    for (let i = 0; i < waiting.length; i += 1) out.push(waiting[i]!.envelope);
    waiting = [];
    queuedCount = 0;
    for (const entries of bgWaiting.values()) {
      for (let i = 0; i < entries.length; i += 1) out.push(entries[i]!.envelope);
    }
    bgWaiting.clear();
    lastFoldAt = now();
    onFold(out);
  };

  const push = (batch: readonly EventEnvelope[]) => {
    let immediate = false;
    let refresh = false;
    const toNotify: { sessionId: string; event: AgentEvent }[] = [];
    const activeTabId = getActiveTabId();

    for (let i = 0; i < batch.length; i += 1) {
      const envelope = batch[i]!;
      const { sessionId, event } = envelope;
      // Main keeps these back; a host from before that still sends them.
      if (unseen(event)) continue;
      const tabId = lookupTabId(sessionId);
      if (tabId === undefined) {
        onUnknown(envelope);
        continue;
      }
      if (
        event.type === "turn.started" ||
        event.type === "turn.completed" ||
        event.type === "turn.failed" ||
        event.type === "session.ended"
      ) {
        seenFirstMessageDelta.delete(sessionId);
        seenFirstReasoningDelta.delete(sessionId);
      }

      if (!isStreamed(event.type)) {
        drainBgInto(sessionId, waiting);
        waiting.push({ envelope, owned: false });
        queuedCount += 1;
        immediate = true;
        if (event.type === "turn.completed" || event.type === "turn.failed") refresh = true;
        toNotify.push({ sessionId, event });
        continue;
      }

      if (tabId !== activeTabId) {
        let held = bgWaiting.get(sessionId);
        if (held === undefined) {
          held = [];
          bgWaiting.set(sessionId, held);
        }
        coalesceInto(held, envelope);
        continue;
      }

      drainBgInto(sessionId, waiting);
      coalesceInto(waiting, envelope);
      queuedCount += 1;
      if (event.type === "message.delta" && !seenFirstMessageDelta.has(sessionId)) {
        seenFirstMessageDelta.add(sessionId);
        immediate = true;
      } else if (event.type === "reasoning.delta" && !seenFirstReasoningDelta.has(sessionId)) {
        seenFirstReasoningDelta.add(sessionId);
        immediate = true;
      }
    }

    if (waiting.length === 0) return;
    if (immediate || queuedCount >= maxQueued) {
      foldWaiting();
      onImmediateEffects(refresh, toNotify);
      return;
    }

    if (timer === undefined) {
      const elapsed = now() - lastFoldAt;
      if (elapsed >= cadenceMs) {
        foldWaiting();
      } else {
        timer = setTimer(foldWaiting, cadenceMs - elapsed);
      }
    }
  };

  const dispose = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
    waiting = [];
    queuedCount = 0;
    bgWaiting.clear();
  };

  return { push, flushSession, flushAll, dispose };
}
