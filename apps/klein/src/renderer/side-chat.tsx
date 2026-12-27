import { Loader2, MessageCircleQuestion, Quote, RotateCcw, SquarePen, X } from "./icons/index.js";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ProviderId } from "@klein-kit/core";
import { Button, IconButton, SendButton, TextArea } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { Markdown, StepTimeline } from "./items.js";
import { inHiddenPane } from "./parked-pane.js";
import { clampPlace, loadPlace, savePlace, type SidePlace } from "./side-chat-place.js";
import { PROVIDER_LABELS } from "./state.js";
import { applyEvent, nextId, type TimelineItem } from "./timeline.js";
import { censorSwearWords as filterSwearWords } from "../shared/profanity.js";

/** Asks a chat's pane to open its side chat, with a question to ask straight away or none. */
export const SIDE_EVENT = "klein:side-question";

export interface SideRequestDetail {
  tabId: string;
  question: string;
}

export function requestSide(tabId: string, question: string): void {
  window.dispatchEvent(new CustomEvent<SideRequestDetail>(SIDE_EVENT, { detail: { tabId, question } }));
}

/** A request as the pane hands it on: a new nonce each time, so the same question can come twice. */
export interface SideRequest {
  question: string;
  nonce: number;
}

type Phase =
  | { kind: "starting" }
  | { kind: "ready"; native: boolean }
  | { kind: "failed"; message: string }
  | { kind: "ended" };

/** One question and what came of it: the work along the way, then the answer. */
interface SideTurn {
  question: Extract<TimelineItem, { kind: "user" }> | undefined;
  work: TimelineItem[];
  answer: Extract<TimelineItem, { kind: "assistant" }> | undefined;
}

export function sideTurns(items: readonly TimelineItem[]): SideTurn[] {
  const turns: SideTurn[] = [];
  for (const item of items) {
    if (item.kind === "user") turns.push({ question: item, work: [], answer: undefined });
    else if (turns.length === 0) turns.push({ question: undefined, work: [item], answer: undefined });
    else turns[turns.length - 1]!.work.push(item);
  }
  // The answer is what the turn ends on; anything said before more work is narration.
  for (const turn of turns) {
    const last = turn.work[turn.work.length - 1];
    if (last?.kind === "assistant") {
      turn.answer = last;
      turn.work = turn.work.slice(0, -1);
    }
  }
  return turns;
}

/** How near the end still counts as at it, for following new output. */
const FOLLOW_SLACK = 24;

/**
 * Side questions about a chat, in a small window over it that can be dragged
 * anywhere in the pane. The questions go to a copy of the chat (see
 * main/side.ts): the chat goes on, and never sees them. Closing ends the copy.
 */
export const SideChat = memo(function SideChat({
  chatId,
  provider,
  request,
  active,
  censorSwearWords = false,
  onClose,
  onQuote,
}: {
  chatId: string;
  provider: ProviderId | undefined;
  request: SideRequest | undefined;
  /** The chat's pane is the one shown. */
  active: boolean;
  censorSwearWords?: boolean;
  onClose: () => void;
  /** Quote an answer in the chat's own composer. */
  onQuote: (text: string) => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sideId = useRef("");
  const phaseRef = useRef<Phase>({ kind: "starting" });
  const [phase, setPhaseState] = useState<Phase>({ kind: "starting" });
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [running, setRunning] = useState(false);
  const [draft, setDraft] = useState("");
  const [place, setPlace] = useState<SidePlace>(loadPlace);
  /** Questions asked before the copy was up; they go once it is. */
  const waiting = useRef<string[]>([]);
  /** Questions asked and not yet answered (or failed): running while there are any. */
  const outstanding = useRef(0);
  const settle = useCallback((count: number) => {
    outstanding.current = count;
    setRunning(count > 0);
  }, []);
  const following = useRef(true);

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const fail = useCallback(
    (message: string) => {
      setItems((current) => [...current, { kind: "notice", id: nextId(), level: "error", message }]);
      settle(Math.max(0, outstanding.current - 1));
    },
    [settle],
  );

  const send = useCallback(
    (question: string) => {
      window.klein.askSide(sideId.current, question).catch((error: unknown) => fail(errorText(error)));
    },
    [fail],
  );

  /** Start a copy of the chat as it is now; whatever was asked while it started goes to it. */
  const start = useCallback(() => {
    const id = crypto.randomUUID();
    sideId.current = id;
    setPhase({ kind: "starting" });
    window.klein.openSide(id, chatId).then(
      (opened) => {
        if (sideId.current !== id) return;
        setPhase({ kind: "ready", native: opened.native });
        // One at a time: the agent queues them as its own turns.
        for (const question of waiting.current.splice(0)) send(question);
      },
      (error: unknown) => {
        if (sideId.current !== id) return;
        setPhase({ kind: "failed", message: errorText(error) });
        settle(0);
      },
    );
  }, [chatId, send, setPhase, settle]);

  useEffect(() => {
    start();
    return () => {
      void window.klein.closeSide(sideId.current).catch(() => undefined);
      sideId.current = "";
    };
  }, [start]);

  useEffect(
    () =>
      window.klein.onSideEvent(({ sideId: from, event }) => {
        if (from !== sideId.current) return;
        setItems((current) => applyEvent(current, event));
        // Questions queue as turns: the last one ending settles it.
        if (event.type === "turn.completed" || event.type === "turn.failed") settle(Math.max(0, outstanding.current - 1));
        if (event.type === "session.error") settle(0);
        if (event.type === "session.ended") {
          settle(0);
          setPhase({ kind: "ended" });
        }
      }),
    [setPhase, settle],
  );

  /** Questions typed while an answer comes: each goes once the one before it is answered. */
  const [later, setLater] = useState<string[]>([]);

  const put = useCallback(
    (question: string) => {
      following.current = true;
      setItems((current) => [...current, { kind: "user", id: nextId(), text: question, at: Date.now() }]);
      settle(outstanding.current + 1);
      const now = phaseRef.current;
      if (now.kind === "ready") send(question);
      else if (now.kind === "starting") waiting.current.push(question);
      else {
        // The copy is gone: a new one takes the question.
        waiting.current.push(question);
        start();
      }
    },
    [send, settle, start],
  );

  const ask = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (trimmed === "") return;
      const question = censorSwearWords ? filterSwearWords(trimmed) : trimmed;
      if (outstanding.current > 0) setLater((current) => [...current, question]);
      else put(question);
    },
    [censorSwearWords, put],
  );

  useEffect(() => {
    if (running || later.length === 0) return;
    const [next, ...rest] = later;
    setLater(rest);
    put(next!);
  }, [later, put, running]);

  const startOver = useCallback(() => {
    void window.klein.closeSide(sideId.current).catch(() => undefined);
    waiting.current = [];
    setItems([]);
    setLater([]);
    settle(0);
    setDraft("");
    start();
    inputRef.current?.focus();
  }, [settle, start]);

  const stop = useCallback(() => {
    // Questions still waiting for the copy to start, or their turn, are dropped, unasked.
    setLater([]);
    settle(Math.max(0, outstanding.current - waiting.current.splice(0).length));
    void window.klein.stopSide(sideId.current).catch(() => undefined);
  }, [settle]);

  // A request from /side or the palette: its question goes now; without one, the field takes the keys.
  const handled = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (request === undefined || handled.current === request.nonce) return;
    handled.current = request.nonce;
    if (request.question.trim() !== "") ask(request.question);
    // After the key that asked (Enter in the chat's composer) is done with: it isn't the side chat's.
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [ask, request]);

  // Back on its tab, the side chat has the keys again only if it had them; nothing is grabbed.
  useEffect(() => {
    if (!active) inputRef.current?.blur();
  }, [active]);

  // ---- place: dragged by its header, kept inside the pane ----

  const fit = useCallback((wanted: SidePlace) => {
    const section = sectionRef.current;
    const pane = section?.parentElement;
    if (!section || !pane) return wanted;
    return clampPlace(
      wanted,
      { width: section.offsetWidth, height: section.offsetHeight },
      { width: pane.clientWidth, height: pane.clientHeight },
    );
  }, []);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    const pane = section?.parentElement;
    if (!section || !pane) return undefined;
    const refit = () => {
      if (inHiddenPane(section)) return;
      setPlace((current) => {
        const next = fit(current);
        return next.right === current.right && next.top === current.top ? current : next;
      });
    };
    refit();
    // The pane resizing, or the side chat growing as answers come in.
    const observer = new ResizeObserver(refit);
    observer.observe(pane);
    observer.observe(section);
    return () => observer.disconnect();
  }, [fit]);

  const drag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button") !== null) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const from = { x: event.clientX, y: event.clientY, place };
    handle.setPointerCapture(event.pointerId);
    sectionRef.current?.setAttribute("data-dragging", "true");
    let last = place;
    const move = (moved: PointerEvent) => {
      last = fit({ right: from.place.right - (moved.clientX - from.x), top: from.place.top + (moved.clientY - from.y) });
      setPlace(last);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", end);
      sectionRef.current?.removeAttribute("data-dragging");
      savePlace(last);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end);
  };

  // ---- the thread: follows new output unless scrolled up ----

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && following.current) body.scrollTop = body.scrollHeight;
  }, [items, phase]);

  const keyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    // Escape stops an answer first; a typed question is never thrown away by it.
    if (running) {
      event.preventDefault();
      stop();
      return;
    }
    if (draft.trim() !== "") return;
    event.preventDefault();
    onClose();
  };

  const turns = sideTurns(items);
  const agent = provider !== undefined ? PROVIDER_LABELS[provider] : "The agent";
  const knows =
    phase.kind === "ready" && !phase.native
      ? `${agent} sees the messages only. Tool output is excluded.`
      : `${agent} has a copy of the full chat.`;
  const last = turns[turns.length - 1];
  const thinking =
    running && last !== undefined && last.answer?.streaming !== true && !last.work.some((item) => isLive(item));

  return (
    <section
      aria-label="Side chat"
      className="side-chat"
      onKeyDown={keyDown}
      ref={sectionRef}
      role="dialog"
      style={{ right: place.right, top: place.top }}
    >
      <header className="side-chat-head" onPointerDown={drag} title="Drag to move">
        <MessageCircleQuestion className="side-chat-mark" size={14} />
        <span className="side-chat-title">Side chat</span>
        <span className="side-chat-agent">{provider !== undefined ? PROVIDER_LABELS[provider] : ""}</span>
        <span className="side-chat-head-gap" />
        <IconButton
          size="sm"
          aria-label="New side chat"
          disabled={items.length === 0 && phase.kind !== "failed" && phase.kind !== "ended"}
          onClick={startOver}
          title="New side chat"
        >
          <SquarePen size={14} />
        </IconButton>
        <IconButton size="sm" aria-label="Close side chat" onClick={onClose} title="Close (Esc)">
          <X size={14} />
        </IconButton>
      </header>

      <div
        className="side-chat-body"
        ref={bodyRef}
        onScroll={(event) => {
          const body = event.currentTarget;
          following.current = body.scrollHeight - body.scrollTop - body.clientHeight <= FOLLOW_SLACK;
        }}
      >
        {turns.length === 0 && (
          <div className="side-chat-empty">
            <p>Ask without interrupting the main chat. Questions stay here.</p>
            <p className="side-chat-knows">{phase.kind === "starting" ? "Starting a copy of this chat…" : knows}</p>
          </div>
        )}
        {turns.map((turn, index) => {
          const settled = !(running && index === turns.length - 1);
          return (
            <div className="side-chat-turn" key={turn.question?.id ?? turn.work[0]?.id ?? index}>
              {turn.question !== undefined && <div className="side-chat-question">{turn.question.text}</div>}
              {turn.work.length > 0 && (
                <div className="side-chat-work">
                  <StepTimeline items={turn.work} running={!settled} />
                </div>
              )}
              {turn.answer !== undefined && (
                <SideAnswer settled={settled && !turn.answer.streaming} text={turn.answer.text} streaming={turn.answer.streaming} onQuote={onQuote} />
              )}
            </div>
          );
        })}
        {(thinking || (phase.kind === "starting" && turns.length > 0)) && (
          <div className="side-chat-status" role="status">
            <Loader2 className="spin" size={12} />
            <span>{phase.kind === "starting" ? "Starting a copy of this chat…" : "Thinking…"}</span>
          </div>
        )}
        {later.map((question, index) => (
          <div className="side-chat-later" key={`${index}:${question}`}>
            <div className="side-chat-question">{question}</div>
            <IconButton
              size="sm"
              aria-label="Don't ask this"
              onClick={() => setLater((current) => current.filter((_, at) => at !== index))}
              title="Don't ask this"
            >
              <X size={12} />
            </IconButton>
          </div>
        ))}
        {phase.kind === "failed" && (
          <div className="side-chat-problem" role="alert">
            <span>{phase.message}</span>
            <Button
              size="sm"
              onClick={() => {
                // What went unanswered goes to the new copy.
                const unanswered = turns.filter((turn) => turn.answer === undefined && turn.question !== undefined);
                waiting.current = unanswered.map((turn) => turn.question!.text);
                settle(waiting.current.length);
                start();
              }}
            >
              <RotateCcw size={12} /> Try again
            </Button>
          </div>
        )}
        {phase.kind === "ended" && (
          <div className="side-chat-problem" role="status">
            <span>Ask another question to start a new side chat.</span>
          </div>
        )}
      </div>

      <form
        className="side-chat-input"
        onSubmit={(event) => {
          event.preventDefault();
          ask(draft);
          setDraft("");
        }}
      >
        <TextArea
          inline
          aria-label="Side question"
          onChange={(event) => setDraft(event.target.value)}
          onInput={(event) => fitHeight(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            // While an answer comes, the next question waits its turn.
            if (draft.trim() === "") return;
            ask(draft);
            setDraft("");
            requestAnimationFrame(() => inputRef.current && fitHeight(inputRef.current));
          }}
          placeholder={turns.length > 0 ? "Ask a follow-up…" : "Ask a side question…"}
          ref={inputRef}
          rows={1}
          spellCheck={false}
          value={draft}
        />
        {running ? (
          <SendButton compact stop onClick={stop} title="Stop (Esc)" />
        ) : (
          <SendButton compact aria-label="Ask" disabled={draft.trim() === ""} type="submit" />
        )}
      </form>
    </section>
  );
});

/** An answer, with Copy and Quote in chat once it's done. */
function SideAnswer({
  text,
  streaming,
  settled,
  onQuote,
}: {
  text: string;
  streaming: boolean;
  settled: boolean;
  onQuote: (text: string) => void;
}) {
  return (
    <div className="side-chat-answer">
      <div className={`msg-assistant${streaming ? " streaming" : ""}`}>
        <Markdown streaming={streaming} text={text} />
      </div>
      {settled && text !== "" && (
        <div className="side-chat-actions">
          <CopyButton size="sm" label="Copy answer" text={text} />
          <Button size="sm" variant="ghost" aria-label="Quote in chat" onClick={() => onQuote(text)} title="Quote in the chat's message">
            <Quote size={12} />
            <span>Quote in chat</span>
          </Button>
        </div>
      )}
    </div>
  );
}

/** Something in a turn's work still going: the answer's not stalled on it. */
function isLive(item: TimelineItem): boolean {
  return (
    (item.kind === "tool" && item.status === "running") ||
    ((item.kind === "reasoning" || item.kind === "assistant") && item.streaming) ||
    (item.kind === "subagent" && item.status === "running")
  );
}

/** Grows with what's typed, up to a few lines; then it scrolls. */
function fitHeight(textarea: HTMLTextAreaElement): void {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(textarea.scrollHeight, 132)}px`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
