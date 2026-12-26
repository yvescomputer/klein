import type { AgentEvent } from "@klein-kit/core";
import type { EventEnvelope, WorkflowUpdate } from "../shared/ipc.js";
import { unseen } from "../shared/unseen-events.js";

/** Target frame window for coalescing streamed text deltas before IPC. */
export const DEFAULT_FLUSH_MS = 16;
/** Hard cap on distinct queued items before flushing early. */
export const DEFAULT_MAX_BATCH = 256;

export interface BatcherOptions {
  intervalMs?: number;
  maxBatch?: number;
  /**
   * When true (default), flush the first text/reasoning delta of a turn — and
   * any delta arriving after an idle gap >= `intervalMs` — immediately (0ms),
   * while still coalescing back-to-back deltas within the frame window.
   */
  leadingEdge?: boolean;
  /** Clock source for idle-gap leading-edge detection (defaults to Date.now). */
  now?: () => number;
}

export interface Batcher<T> {
  push(item: T): void;
  flush(): void;
  clear(): void;
}

interface Coalescer<T> {
  /** Scope within which relative event ordering must be preserved (e.g. a session or workflow run). */
  scope(item: T): string;
  /** True when the window shows nothing of the item, so it is never sent. */
  unseen(item: T): boolean;
  /** True when the item is a coalescable delta (avoids per-token key string allocations). */
  isDelta(item: T): boolean;
  /** Streamed text delta channel eligible for independent leading-edge TTFT flush. */
  textKind?(item: T): "message" | "reasoning" | undefined;
  /** True when the item starts or ends a turn so the next text delta flushes immediately. */
  resetsTurn?(item: T): boolean;
  /** True when the scope ended and its tracking state can be evicted. */
  endsScope?(item: T): boolean;
  /** True when two deltas in the same scope can be merged in place. */
  sameDelta(target: T, next: T): boolean;
  /** True when the item should be delivered immediately (approvals, turn completion, errors). */
  urgent(item: T): boolean;
  /** Shallow copy for safe in-place delta concatenation without mutating the caller's object. */
  clone(item: T): T;
  /** Append `next`'s delta text/chunk onto `target` in place. */
  merge(target: T, next: T): void;
}

function createBatcher<T>(
  onFlush: (batch: T[]) => void,
  coalescer: Coalescer<T>,
  options: BatcherOptions = {},
): Batcher<T> {
  const intervalMs = options.intervalMs ?? DEFAULT_FLUSH_MS;
  const maxBatch = options.maxBatch ?? DEFAULT_MAX_BATCH;
  const leadingEdge = options.leadingEdge ?? true;
  const now = options.now ?? Date.now;
  let queue: T[] = [];
  const tails = new Map<string, T>();
  /** Per-scope leading-edge tracking, keeping reasoning and message channels independent. */
  interface LeadingTrack {
    seenMessage: boolean;
    seenReasoning: boolean;
    lastMessageAt: number | undefined;
    lastReasoningAt: number | undefined;
  }
  const leadingByScope = new Map<string, LeadingTrack>();
  const trackFor = (scope: string): LeadingTrack => {
    let entry = leadingByScope.get(scope);
    if (!entry) {
      entry = {
        seenMessage: false,
        seenReasoning: false,
        lastMessageAt: undefined,
        lastReasoningAt: undefined,
      };
      leadingByScope.set(scope, entry);
    }
    return entry;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const flush = () => {
    cancel();
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    tails.clear();
    if (leadingEdge) {
      const ts = now();
      for (const item of batch) {
        if (!coalescer.isDelta(item)) continue;
        const kind = coalescer.textKind ? coalescer.textKind(item) : "message";
        if (kind === undefined) continue;
        const track = trackFor(coalescer.scope(item));
        if (kind === "reasoning") track.lastReasoningAt = ts;
        else track.lastMessageAt = ts;
      }
    }
    onFlush(batch);
  };

  const push = (item: T) => {
    if (coalescer.unseen(item)) return;
    const scope = coalescer.scope(item);
    let immediate = coalescer.urgent(item);
    if (coalescer.endsScope?.(item) || coalescer.resetsTurn?.(item)) {
      leadingByScope.delete(scope);
    }

    if (coalescer.isDelta(item)) {
      const kind = coalescer.textKind ? coalescer.textKind(item) : "message";
      if (leadingEdge && kind !== undefined) {
        const ts = now();
        const track = trackFor(scope);
        const seen = kind === "reasoning" ? track.seenReasoning : track.seenMessage;
        const lastAt = kind === "reasoning" ? track.lastReasoningAt : track.lastMessageAt;
        if (!seen || lastAt === undefined || ts - lastAt >= intervalMs) {
          immediate = true;
          if (kind === "reasoning") {
            track.seenReasoning = true;
            track.lastReasoningAt = ts;
          } else {
            track.seenMessage = true;
            track.lastMessageAt = ts;
          }
        }
      }
      const tail = tails.get(scope);
      if (tail !== undefined && coalescer.sameDelta(tail, item)) {
        coalescer.merge(tail, item);
        if (immediate) flush();
        return;
      }
      const copy = coalescer.clone(item);
      queue.push(copy);
      tails.set(scope, copy);
    } else {
      // A non-delta event breaks coalescing for this scope so ordering stays exact.
      tails.delete(scope);
      queue.push(item);
    }

    if (immediate || queue.length >= maxBatch) {
      flush();
      return;
    }
    if (timer === undefined) {
      timer = setTimeout(flush, intervalMs);
      timer.unref?.();
    }
  };

  const clear = () => {
    cancel();
    queue = [];
    tails.clear();
    leadingByScope.clear();
  };

  return { push, flush, clear };
}

function isAgentDelta(event: AgentEvent): boolean {
  return event.type === "message.delta" || event.type === "reasoning.delta" || event.type === "tool.output";
}

function agentTextDeltaKind(event: AgentEvent): "message" | "reasoning" | undefined {
  if (event.type === "message.delta") return "message";
  if (event.type === "reasoning.delta") return "reasoning";
  return undefined;
}

function resetsAgentTurn(event: AgentEvent): boolean {
  return (
    event.type === "turn.started" ||
    event.type === "turn.completed" ||
    event.type === "turn.failed" ||
    event.type === "session.ended"
  );
}

function sameAgentDelta(a: AgentEvent, b: AgentEvent): boolean {
  if (a.type !== b.type || a.subagentId !== b.subagentId) return false;
  if (a.type === "tool.output" && b.type === "tool.output") return a.toolId === b.toolId;
  return a.turnId === b.turnId;
}

function isUrgentAgentEvent(event: AgentEvent): boolean {
  return (
    event.type === "turn.started" ||
    event.type === "permission.requested" ||
    event.type === "permission.resolved" ||
    event.type === "turn.completed" ||
    event.type === "turn.failed" ||
    event.type === "session.ended" ||
    event.type === "session.error"
  );
}

function mergeAgentDelta(target: AgentEvent, next: AgentEvent): void {
  if (target.type === "message.delta" && next.type === "message.delta") {
    target.text += next.text;
  } else if (target.type === "reasoning.delta" && next.type === "reasoning.delta") {
    target.text += next.text;
  } else if (target.type === "tool.output" && next.type === "tool.output") {
    target.chunk += next.chunk;
  }
}

/**
 * Coalesces streamed text deltas per chat session on a frame window before
 * crossing the Electron IPC boundary, while preserving exact per-session order
 * and flushing approvals, errors and turn endings immediately.
 */
export function createSessionEventBatcher(
  onFlush: (batch: EventEnvelope[]) => void,
  options?: BatcherOptions,
): Batcher<EventEnvelope> {
  return createBatcher<EventEnvelope>(
    onFlush,
    {
      scope: (envelope) => envelope.sessionId,
      unseen: (envelope) => unseen(envelope.event),
      isDelta: (envelope) => isAgentDelta(envelope.event),
      textKind: (envelope) => agentTextDeltaKind(envelope.event),
      resetsTurn: (envelope) => resetsAgentTurn(envelope.event),
      endsScope: (envelope) => envelope.event.type === "session.ended",
      sameDelta: (target, next) => sameAgentDelta(target.event, next.event),
      urgent: (envelope) => isUrgentAgentEvent(envelope.event),
      clone: (envelope) => ({ ...envelope, event: { ...envelope.event } }),
      merge: (target, next) => mergeAgentDelta(target.event, next.event),
    },
    options,
  );
}

interface WorkflowAgentEvent {
  type: "agent";
  stepId: string;
  event: AgentEvent;
}

function workflowAgentEvent(update: WorkflowUpdate): WorkflowAgentEvent | undefined {
  const event = update.event;
  if (
    event !== null &&
    typeof event === "object" &&
    (event as { type?: unknown }).type === "agent" &&
    typeof (event as { stepId?: unknown }).stepId === "string" &&
    (event as { event?: unknown }).event !== null &&
    typeof (event as { event?: unknown }).event === "object"
  ) {
    return event as WorkflowAgentEvent;
  }
  return undefined;
}

/** A step's agent event, when the update says nothing else. */
function onlyAgentEvent(update: WorkflowUpdate): WorkflowAgentEvent | undefined {
  if (update.changes !== undefined || update.finished !== undefined || update.approval !== undefined || update.note !== undefined) {
    return undefined;
  }
  return workflowAgentEvent(update);
}

/**
 * Coalesces streamed agent deltas per workflow run and step before crossing
 * IPC, flushing approvals and completion updates immediately.
 */
export function createWorkflowUpdateBatcher(
  onFlush: (batch: WorkflowUpdate[]) => void,
  options?: BatcherOptions,
): Batcher<WorkflowUpdate> {
  return createBatcher<WorkflowUpdate>(
    onFlush,
    {
      scope: (update) => `${update.runId}:${update.go ?? ""}`,
      unseen: (update) => {
        const wrapped = onlyAgentEvent(update);
        return wrapped !== undefined && unseen(wrapped.event);
      },
      isDelta: (update) => {
        const wrapped = onlyAgentEvent(update);
        return wrapped !== undefined && isAgentDelta(wrapped.event);
      },
      textKind: (update) => {
        const wrapped = workflowAgentEvent(update);
        return wrapped !== undefined ? agentTextDeltaKind(wrapped.event) : undefined;
      },
      resetsTurn: (update) => {
        if (update.finished !== undefined) return true;
        const wrapped = workflowAgentEvent(update);
        return wrapped !== undefined && resetsAgentTurn(wrapped.event);
      },
      endsScope: (update) => update.finished !== undefined,
      sameDelta: (target, next) => {
        const a = workflowAgentEvent(target);
        const b = workflowAgentEvent(next);
        return a !== undefined && b !== undefined && a.stepId === b.stepId && sameAgentDelta(a.event, b.event);
      },
      urgent: (update) => {
        if (update.finished !== undefined || update.approval !== undefined) return true;
        const wrapped = workflowAgentEvent(update);
        return wrapped !== undefined && isUrgentAgentEvent(wrapped.event);
      },
      clone: (update) => {
        const wrapped = workflowAgentEvent(update);
        if (wrapped === undefined) return { ...update };
        return { ...update, event: { ...wrapped, event: { ...wrapped.event } } };
      },
      merge: (target, next) => {
        const targetWrapped = workflowAgentEvent(target);
        const nextWrapped = workflowAgentEvent(next);
        if (targetWrapped !== undefined && nextWrapped !== undefined) {
          mergeAgentDelta(targetWrapped.event, nextWrapped.event);
        }
      },
    },
    options,
  );
}

/**
 * Coalesces full-snapshot broadcasts (e.g. `klein:workspace`) on a frame window
 * and skips sending when the revision has not changed since the last send.
 */
export interface CoalescedBroadcaster {
  schedule(): void;
  flush(): void;
  clear(): void;
}

export function createCoalescedBroadcaster<T>(
  getRevision: () => number,
  buildPayload: () => T,
  onSend: (payload: T) => void,
  intervalMs = DEFAULT_FLUSH_MS,
): CoalescedBroadcaster {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSentRevision = -1;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    const rev = getRevision();
    if (rev === lastSentRevision) return;
    lastSentRevision = rev;
    onSend(buildPayload());
  };

  const schedule = () => {
    if (getRevision() === lastSentRevision) return;
    if (timer !== undefined) return;
    timer = setTimeout(flush, intervalMs);
    timer.unref?.();
  };

  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    lastSentRevision = -1;
  };

  return { schedule, flush, clear };
}

/**
 * Ensures an arbitrary value is safe for Electron's structured-clone IPC
 * without `JSON.parse(JSON.stringify(...))`. Fast-paths plain JSON objects
 * and arrays with zero allocations when every nested value is already clean.
 */
export function sanitizeForIpc<T>(value: T): T {
  const seen = new Set<object>();
  return sanitizeNode(value, seen) as T;
}

function sanitizeNode(value: unknown, seen: Set<object>): unknown {
  if (value === null || value === undefined) return value;
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean") return value;
  if (type === "function" || type === "symbol") return undefined;
  if (type === "bigint") return value.toString();
  if (type !== "object") return undefined;

  const obj = value as object;
  if (seen.has(obj)) return undefined;

  if (Array.isArray(obj)) {
    seen.add(obj);
    let out: unknown[] | undefined;
    for (let i = 0; i < obj.length; i += 1) {
      const item = obj[i];
      const next = sanitizeNode(item, seen);
      if (next !== item) {
        if (out === undefined) out = obj.slice();
        out[i] = next === undefined ? null : next;
      }
    }
    seen.delete(obj);
    return out ?? obj;
  }

  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    // Preserve Date and typed arrays directly; convert class instances / Errors to plain objects.
    if (obj instanceof Date || ArrayBuffer.isView(obj) || obj instanceof ArrayBuffer) return obj;
    if (typeof (obj as { toJSON?: unknown }).toJSON === "function") {
      seen.add(obj);
      const converted = sanitizeNode((obj as { toJSON(): unknown }).toJSON(), seen);
      seen.delete(obj);
      return converted;
    }
    if (obj instanceof Error) {
      return { name: obj.name, message: obj.message };
    }
  }

  seen.add(obj);
  const rec = obj as Record<string, unknown>;
  let out: Record<string, unknown> | undefined = proto !== Object.prototype && proto !== null ? {} : undefined;
  for (const key in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
    const entry = rec[key];
    const next = sanitizeNode(entry, seen);
    if (out !== undefined) {
      if (next !== undefined) out[key] = next;
    } else if (next !== entry || (entry !== undefined && next === undefined)) {
      out = {};
      for (const prevKey in rec) {
        if (prevKey === key) break;
        if (!Object.prototype.hasOwnProperty.call(rec, prevKey)) continue;
        if (rec[prevKey] !== undefined) out[prevKey] = rec[prevKey];
      }
      if (next !== undefined) out[key] = next;
    }
  }
  seen.delete(obj);
  return out ?? rec;
}
