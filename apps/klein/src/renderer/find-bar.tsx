import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ChevronDown, ChevronUp, Search, X } from "./icons/index.js";
import { IconButton, TextField } from "./controls.js";
import {
  findMatches,
  findSegments,
  freshQuery,
  locateInChunks,
  matchFrom,
  matchLabel,
  normalizeQuery,
  pickOnScreen,
  placeIndex,
  revealId,
  stepMatch,
  type ChunkMatch,
  type FindMatch,
  type FindOrigin,
  type FindPlace,
  type FindSegment,
  type TextChunk,
} from "./find.js";
import type { RevealBus } from "./find-reveal.js";
import { modalOpen } from "./hooks.js";
import type { PathBase, TurnBlock } from "./workgroups.js";

/** Highlight names, styled by ::highlight() in styles.css. */
const ALL = "klein-find";
const CURRENT = "klein-find-current";

/** Past this many highlighted matches the rest go unmarked; the count still has them. */
const MAX_PAINTED = 10_000;

/** Text in these, inside a segment, is chrome rather than content: a code block's label and Copy, a diff's gutters. */
const SKIP = "button, svg, .code-head, .diff-no, .diff-sign, .diff-hunk, .diff-note, .diff-empty";
/** Elements that start a new line of text, so a match can't run from one into the next. */
const BLOCK = "div, p, li, pre, tr, td, th, h1, h2, h3, h4, h5, h6, blockquote, br, hr";

/** Room the bar itself takes at the top of the thread; a match isn't left under it. */
const BAR_CLEARANCE = 56;
/** How long a match is held in place while the rows around it ease open. */
const ANCHOR_MS = 600;
const NO_TURNS: readonly TurnBlock[] = [];

interface DrawnText {
  chunks: TextChunk[];
  nodes: Text[];
}

/** A segment's drawn text, chunk by chunk, leaving out the chrome inside it. */
function drawnText(root: HTMLElement): DrawnText {
  const chunks: TextChunk[] = [];
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let block: Element | null = null;
  let position = 0;
  // A run inside `data-find-at` restarts the count where the segment's text resumes (a clipped output's tail).
  let resumed: Element | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent === null) continue;
    const skipped = parent.closest(SKIP);
    if (skipped !== null && skipped !== root && root.contains(skipped)) continue;
    const text = node as Text;
    const value = text.data;
    const nearest = parent.closest(BLOCK);
    const inner = nearest !== null && root.contains(nearest) ? nearest : root;
    let breakBefore = block !== null && inner !== block;
    block = inner;
    const marker = parent.closest("[data-find-at]");
    if (marker !== null && marker !== resumed && root.contains(marker)) {
      resumed = marker;
      position = Number(marker.getAttribute("data-find-at"));
      // What's left out before it isn't drawn: a match can't join the text either side.
      breakBefore = true;
    }
    chunks.push({ text: value, at: position, breakBefore });
    nodes.push(text);
    position += value.length;
  }
  return { chunks, nodes };
}

function toRange(nodes: readonly Text[], match: ChunkMatch): Range {
  const range = document.createRange();
  range.setStart(nodes[match.startChunk]!, match.startOffset);
  range.setEnd(nodes[match.endChunk]!, match.endOffset);
  return range;
}

function segmentElement(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-find="${CSS.escape(id)}"]`);
}

/** Whether the element sits in a disclosure that is shut or still easing open. */
function shut(element: HTMLElement): boolean {
  return element.closest('.expand[data-open="false"]') !== null;
}

function setHighlight(name: string, ranges: Range[]): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  if (ranges.length === 0) CSS.highlights.delete(name);
  else CSS.highlights.set(name, new Highlight(...ranges));
}

function clearHighlights(): void {
  setHighlight(ALL, []);
  setHighlight(CURRENT, []);
}

/** Scrolls the boxes between a match and the thread (a long output, a clamped group, wide code) to show it. */
function revealInScrollers(range: Range, thread: HTMLElement): void {
  for (let node = range.startContainer.parentElement; node !== null && node !== thread; node = node.parentElement) {
    const vertical = node.scrollHeight > node.clientHeight + 1;
    const horizontal = node.scrollWidth > node.clientWidth + 1;
    if (!vertical && !horizontal) continue;
    const style = getComputedStyle(node);
    const rect = range.getBoundingClientRect();
    const box = node.getBoundingClientRect();
    if (vertical && /auto|scroll/.test(style.overflowY) && (rect.top < box.top || rect.bottom > box.bottom)) {
      node.scrollTop += rect.top - box.top - (box.height - rect.height) / 2;
    }
    if (horizontal && /auto|scroll/.test(style.overflowX) && (rect.left < box.left || rect.right > box.right)) {
      node.scrollLeft += rect.left - box.left - (box.width - rect.width) / 2;
    }
  }
}

/** A match to open the bar at: what to look for, and the row that has it. */
export interface FindTarget {
  query: string;
  segment: string;
}

export interface FindBarProps {
  /** The chat's pane is the one on screen; only it answers the find keys. */
  active: boolean;
  turns: readonly TurnBlock[];
  pathBase: PathBase;
  /** Whether `turns` have all their text yet; the first match waits for it. */
  ready: boolean;
  threadRef: RefObject<HTMLDivElement | null>;
  /** The thread's content, watched for the rows a match lives in changing. */
  inner: HTMLDivElement | null;
  bus: RevealBus;
  /** Following the newest output: a new search starts from the end. */
  following: boolean;
  /** What covers the bottom of the thread (the composer), so a match isn't scrolled under it. */
  bottomInset: number;
  /** Where the chat was opened from a search result; each new one opens the bar at its match. */
  target?: FindTarget | undefined;
  /** The reader took over the find (typed, stepped or closed it), so its target no longer counts. */
  onTakeOver?: () => void;
  /** A match is being shown: stop following the newest output while it's brought out. */
  onShowMatch: () => void;
  /** The match is in place; the thread may be back at its end, and following again. */
  onShown: () => void;
  /** The bar closed; focus goes back to the conversation's input. */
  onClose: () => void;
  /** Optional callback notified when the bar opens or closes so the parent can skip passing live `turns` while closed. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * Find in chat: ⌘F / Ctrl+F opens a bar over the thread that counts and
 * highlights every match (messages, tool rows and their output, code, and
 * work folded away) and steps through them with Enter and Shift+Enter, F3,
 * or ⌘G. A match behind a fold opens the fold. Matches are counted from the
 * conversation rather than the page, so folded work is searched without
 * drawing it; only the rows on screen are walked for highlights.
 */
export const FindBar = memo(function FindBar({
  active,
  turns,
  pathBase,
  ready,
  threadRef,
  inner,
  bus,
  following,
  bottomInset,
  target,
  onTakeOver,
  onShowMatch,
  onShown,
  onClose,
  onOpenChange,
}: FindBarProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);
  const [query, setQuery] = useState("");
  // Typing stays quick while a huge chat is searched behind it, and a
  // streaming reply doesn't search again on every token. While closed, pass a
  // stable empty list so streaming tokens never schedule deferred re-renders.
  const search = useDeferredValue(open ? query : "");
  // Whether the turns are whole goes with them: the query must not be used up on ones that are not.
  const { turns: searchedTurns, ready: whole } = useDeferredValue(useMemo(
    () => ({ turns: open ? turns : NO_TURNS, ready: open && ready }),
    [open, ready, turns],
  ));
  const inputRef = useRef<HTMLInputElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  /** The match on show, by place rather than index, so new output doesn't move it. `seq` asks for it to be shown. */
  const [current, setCurrent] = useState<(FindPlace & { seq: number }) | null>(null);
  /** Requests to show a match so far; each gets the next number, so none is mistaken for one already shown. */
  const requests = useRef(0);
  const origin = useRef<FindOrigin>("end");

  const segments = useMemo(
    () => (open && search !== "" ? findSegments(searchedTurns, pathBase) : []),
    [open, search, searchedTurns, pathBase],
  );
  const positions = useMemo(() => new Map(segments.map((segment, index) => [segment.id, index])), [segments]);
  const matches = useMemo(() => findMatches(segments, search), [segments, search]);

  const index = useMemo(() => placeIndex(current, matches, positions), [current, matches, positions]);

  const place = useCallback(
    (match: FindMatch | undefined) =>
      match === undefined ? null : { segment: segments[match.segment]!.id, start: match.start },
    [segments],
  );

  // A new query shows its first match from where the search began.
  const searched = useRef("");
  // Opened at a match: the bar comes up with its query, and the focus stays where it is.
  const aimed = useRef<FindTarget | undefined>(undefined);
  /** The target's row, until the search has come to it. */
  const awaited = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!active || target === undefined || aimed.current === target) return;
    aimed.current = target;
    awaited.current = target.segment;
    origin.current = { segment: target.segment, start: 0 };
    // The same query again is a new search; another one still in the field is not.
    searched.current = query === target.query ? "" : query;
    setFocusRequest(0);
    setCurrent(null);
    setQuery(target.query);
    setOpen(true);
  }, [active, target]);
  // Only a new query moves the view; the matches changing under it (new output) don't.
  useEffect(() => {
    if (!whole || !freshQuery(open, query, search, searched.current)) return;
    if (awaited.current !== undefined && !positions.has(awaited.current)) return;
    awaited.current = undefined;
    searched.current = search;
    const first = place(matches[matchFrom(matches, segments, origin.current)]);
    setCurrent(first === null ? null : { ...first, seq: (requests.current += 1) });
  }, [open, query, search, matches, whole, target]);

  const step = useCallback(
    (direction: 1 | -1) => {
      const next = place(matches[stepMatch(index, matches.length, direction)]);
      if (next === null) return;
      onTakeOver?.();
      origin.current = next;
      setCurrent({ ...next, seq: (requests.current += 1) });
    },
    [index, matches, onTakeOver, place],
  );

  /** Where a search starts: the first row on screen, or the end while following. */
  const startHere = useCallback((): FindOrigin => {
    const thread = threadRef.current;
    if (following || thread === null || inner === null) return "end";
    const top = thread.getBoundingClientRect().top + BAR_CLEARANCE;
    for (const element of inner.querySelectorAll<HTMLElement>("[data-find]")) {
      const rect = element.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > top) return { segment: element.dataset["find"] ?? "", start: 0 };
    }
    return "end";
  }, [following, inner, threadRef]);

  const show = useCallback(() => {
    if (!open) {
      origin.current = startHere();
      // Text picked in the thread is what to look for, like a browser's find.
      const selection = window.getSelection();
      const picked = selection?.toString().trim() ?? "";
      const anchor = selection?.anchorNode ?? null;
      if (picked !== "" && picked.length <= 200 && !picked.includes("\n") && anchor !== null && inner?.contains(anchor)) {
        setQuery(picked);
      }
      searched.current = "";
      setCurrent(null);
      setOpen(true);
    }
    setFocusRequest((value) => value + 1);
  }, [inner, open, startHere]);

  const close = useCallback(() => {
    onTakeOver?.();
    awaited.current = undefined;
    setOpen(false);
    setCurrent(null);
    bus.settle();
    clearHighlights();
    onClose();
  }, [bus, onClose, onTakeOver]);

  useLayoutEffect(() => {
    if (!open || focusRequest === 0) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open, focusRequest]);

  // ⌘F / Ctrl+F opens (or refocuses) the bar; F3 and ⌘G step, Shift going back.
  useEffect(() => {
    if (!active) return undefined;
    const mac = document.body.dataset["platform"] === "darwin";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (modalOpen() || target?.closest(".overlay, [role=dialog]") != null) return;
      const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const letter = event.key.toLowerCase();
      if (command && !event.shiftKey && (letter === "f" || (event.code === "KeyF" && !/^[a-z]$/.test(letter)))) {
        event.preventDefault();
        show();
        return;
      }
      const again = event.key === "F3" && !event.ctrlKey && !event.metaKey;
      const commandAgain = command && (letter === "g" || event.code === "KeyG");
      if (!again && !commandAgain) return;
      event.preventDefault();
      if (!open || query === "") show();
      else step(event.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, open, query, show, step]);

  // Edit › Find in Chat in the menu.
  useEffect(() => {
    if (!active) return undefined;
    window.addEventListener("klein:find", show);
    return () => window.removeEventListener("klein:find", show);
  }, [active, show]);

  // Escape from the thread itself (after clicking into its text) closes too.
  useEffect(() => {
    if (!active || !open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as Node;
      if (target !== document.body && !(threadRef.current?.contains(target) ?? false)) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, close, open, threadRef]);

  // Everything the walk below needs, read fresh when it runs late.
  const live = useRef({ segments, matches, index, search, positions });
  live.current = { segments, matches, index, search, positions };

  /** The current match on screen, or why not yet. */
  const locate = useCallback((): Range | "folded" | null => {
    const { segments, matches, index, search } = live.current;
    const match = matches[index];
    const thread = threadRef.current;
    if (match === undefined || thread === null) return null;
    const segment = segments[match.segment]!;
    const element = segmentElement(thread, segment.id);
    if (element === null || shut(element)) return null;
    const drawn = drawnText(element);
    const onScreen = locateInChunks(drawn.chunks, search);
    const pick = pickOnScreen(onScreen, match, segment.exact);
    if (pick < 0) return null;
    const range = toRange(drawn.nodes, onScreen[pick]!);
    // Long text folded to its first lines: open it when the match is past the fold.
    // Its last two lines fade out, so a match there counts as folded away too.
    const fold = element.closest<HTMLElement>('.folded[data-folded="true"]');
    if (fold !== null) {
      const line = parseFloat(getComputedStyle(fold).lineHeight) || 20;
      if (range.getBoundingClientRect().bottom > fold.getBoundingClientRect().bottom - 1.5 * line) return "folded";
    }
    // An approval's one line, cut off where the answers start.
    const line = element.closest<HTMLElement>(".ask-title, .ask-summary");
    if (line !== null && range.getBoundingClientRect().right > line.getBoundingClientRect().right + 1) return "folded";
    return range;
  }, [threadRef]);

  // Highlights every match drawn in the thread, again whenever the rows change.
  const paintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const paint = useCallback(() => {
    paintTimer.current = undefined;
    const { segments, matches, search } = live.current;
    if (inner === null || search === "" || matches.length === 0) {
      clearHighlights();
      return;
    }
    const matched = new Set<string>();
    for (const match of matches) matched.add(segments[match.segment]!.id);
    const ranges: Range[] = [];
    for (const element of inner.querySelectorAll<HTMLElement>("[data-find]")) {
      if (ranges.length >= MAX_PAINTED) break;
      if (!matched.has(element.dataset["find"] ?? "") || shut(element)) continue;
      const drawn = drawnText(element);
      for (const found of locateInChunks(drawn.chunks, search)) ranges.push(toRange(drawn.nodes, found));
    }
    setHighlight(ALL, ranges);
    const range = locate();
    setHighlight(CURRENT, range instanceof Range ? [range] : []);
  }, [inner, locate]);

  const schedulePaint = useCallback(() => {
    if (paintTimer.current === undefined) paintTimer.current = setTimeout(paint, 120);
  }, [paint]);

  useEffect(() => {
    if (!open || !active || inner === null) {
      clearTimeout(paintTimer.current);
      paintTimer.current = undefined;
      if (active) clearHighlights();
      return undefined;
    }
    const observer = new MutationObserver(schedulePaint);
    observer.observe(inner, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      clearTimeout(paintTimer.current);
      paintTimer.current = undefined;
    };
  }, [active, inner, open, schedulePaint]);

  // New matches (a new query, or output arriving) repaint soon after.
  useEffect(() => {
    if (open && active) schedulePaint();
  }, [active, open, matches, schedulePaint]);

  // Shows the current match: opens what it sits behind, waits for it to be
  // drawn, scrolls it to the middle of the thread unless it's in view, then
  // holds it there while the rows around it finish easing open. Once per
  // request: coming back to the tab leaves the thread where it was, and the
  // repaint marks the match again.
  const seq = current?.seq;
  const shownSeq = useRef<number | undefined>(undefined);
  useEffect(() => {
    const thread = threadRef.current;
    const { segments, matches, index, search } = live.current;
    const match = matches[index];
    if (!active || !open || seq === undefined || thread === null || match === undefined) return undefined;
    if (shownSeq.current === seq) return undefined;
    shownSeq.current = seq;
    const segment: FindSegment = segments[match.segment]!;
    const length = normalizeQuery(search).length;
    setHighlight(CURRENT, []);
    bus.reveal({ chain: segment.reveal, segment: segment.id, start: match.start, length });
    onShowMatch();
    let frame = 0;
    let tries = 0;
    let unfolded = false;
    // Whether the match was handed back (onShown) before this is cut short.
    let done = false;
    let anchored: { y: number; until: number } | null = null;
    // The reader's own scrolling lets go of the match.
    const letGo = () => {
      if (anchored === null) return;
      anchored = null;
      cancelAnimationFrame(frame);
      done = true;
      onShown();
    };
    thread.addEventListener("wheel", letGo, { passive: true });
    thread.addEventListener("pointerdown", letGo);
    thread.addEventListener("touchstart", letGo, { passive: true });

    const tick = () => {
      if (anchored !== null) {
        const range = locate();
        if (!(range instanceof Range) || performance.now() > anchored.until) {
          anchored = null;
          done = true;
          onShown();
          return;
        }
        const y = range.getBoundingClientRect().top;
        if (Math.abs(y - anchored.y) > 0.5) thread.scrollTop += y - anchored.y;
        frame = requestAnimationFrame(tick);
        return;
      }
      const range = locate();
      if (range === "folded" && !unfolded) {
        unfolded = true;
        bus.reveal({ chain: [revealId.fold(segment.id)], segment: segment.id, start: match.start, length });
      }
      if (!(range instanceof Range)) {
        // Rows mount a frame or two after they're opened.
        tries += 1;
        if (tries < 45) frame = requestAnimationFrame(tick);
        else {
          bus.settle();
          done = true;
          onShown();
        }
        return;
      }
      bus.settle();
      setHighlight(CURRENT, [range]);
      revealInScrollers(range, thread);
      const rect = range.getBoundingClientRect();
      const box = thread.getBoundingClientRect();
      const top = box.top + BAR_CLEARANCE;
      const bottom = box.bottom - bottomInset - 16;
      if (rect.top < top || rect.bottom > bottom) {
        thread.scrollTop += rect.top - (top + Math.max(0, bottom - top - rect.height) / 2);
      }
      anchored = { y: range.getBoundingClientRect().top, until: performance.now() + ANCHOR_MS };
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      // Cut short (the bar closed, the tab left, the next query): nothing mounting
      // later should open for this match, and the thread follows again if it's
      // still at its end, so a streaming reply isn't left growing out of view.
      bus.settle();
      if (!done) onShown();
      thread.removeEventListener("wheel", letGo);
      thread.removeEventListener("pointerdown", letGo);
      thread.removeEventListener("touchstart", letGo);
    };
    // Runs once per request to show a match, not again when it merely moves.
  }, [seq, active, open]);

  // Hidden panes keep their search but not the page's highlights.
  useEffect(() => {
    if (!active || !open) return undefined;
    return () => clearHighlights();
  }, [active, open]);

  if (!open) return null;
  const count = matches.length;
  const label = query === "" ? "" : search !== query && count === 0 ? "" : matchLabel(index, count);
  return (
    <div
      aria-label="Find in chat"
      className="find-bar"
      // Escape closes from anywhere in the bar, a button tabbed to included.
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      role="search"
    >
      <Search className="find-icon" size={14} />
      <TextField
        inline
        aria-label="Find in chat"
        className="find-input"
        onChange={(event) => {
          onTakeOver?.();
          awaited.current = undefined;
          setQuery(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
        placeholder="Find in chat"
        ref={inputRef}
        spellCheck={false}
        value={query}
      />
      {label !== "" && (
        <span aria-live="polite" className="find-count">
          {label}
        </span>
      )}
      <span className="find-divider" />
      <IconButton
        aria-label="Previous match"
        disabled={count === 0}
        onClick={() => step(-1)}
        // Clicking keeps the field focused, so Enter and Shift+Enter go on stepping, as in a browser.
        onMouseDown={(event) => event.preventDefault()}
        title="Previous match  Shift+Enter"
      >
        <ChevronUp size={14} />
      </IconButton>
      <IconButton
        aria-label="Next match"
        disabled={count === 0}
        onClick={() => step(1)}
        onMouseDown={(event) => event.preventDefault()}
        title="Next match  Enter"
      >
        <ChevronDown size={14} />
      </IconButton>
      <IconButton aria-label="Close find" onClick={close} title="Close  Esc">
        <X size={14} />
      </IconButton>
    </div>
  );
});
