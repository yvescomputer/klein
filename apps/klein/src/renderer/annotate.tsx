import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Reply } from "./icons/index.js";
import { ItemButton, SendButton, TextField } from "./controls.js";

/** Highlight name, styled by ::highlight() in styles.css. */
const HIGHLIGHT = "klein-annotation";

/** Each pane's annotated passages; the highlight is all of them, as hidden panes paint nothing. */
const paneRanges = new Map<string, Range[]>();

function paintPane(paneId: string, ranges: Range[]): void {
  if (ranges.length === 0) paneRanges.delete(paneId);
  else paneRanges.set(paneId, ranges);
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  const all = [...paneRanges.values()].flat();
  if (all.length === 0) CSS.highlights.delete(HIGHLIGHT);
  else CSS.highlights.set(HIGHLIGHT, new Highlight(...all));
}

/** A passage on its way into the message, with what the user said about it. */
export interface SelectedPassage {
  text: string;
  note?: string;
  /** Goes in through the prompt's field; false when its chat is already out of sight. */
  focus: boolean;
}

/** Where quoted text is in the thread, by the text, so it stays marked while the message holds it. */
export type QuotedRanges = Map<string, Range[]>;

export function rememberRange(ranges: QuotedRanges, text: string, range: Range): void {
  ranges.set(text, [...(ranges.get(text) ?? []), range]);
}

interface Passage {
  range: Range;
  text: string;
  /** Where the selection sits, in the layer's own coordinates. */
  top: number;
  bottom: number;
  centre: number;
  /** Too near the top of the thread for anything to fit over it. */
  below: boolean;
}

/** The selection, when it's a passage of one finished reply in `layer`. */
function selectedPassage(layer: HTMLElement): Passage | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const reply = start?.closest<HTMLElement>(".msg-assistant");
  if (!reply || !layer.contains(reply) || reply.classList.contains("streaming")) return undefined;
  if (!reply.contains(range.endContainer)) return undefined;
  const text = selection.toString().trim();
  if (!text) return undefined;
  return place(layer, range.cloneRange(), text);
}

function place(layer: HTMLElement, range: Range, text: string): Passage | undefined {
  if (![...range.getClientRects()].some((rect) => rect.width > 0)) return undefined;
  const box = range.getBoundingClientRect();
  const origin = layer.getBoundingClientRect();
  const viewport = layer.closest(".thread")?.getBoundingClientRect() ?? origin;
  return {
    range,
    text,
    top: box.top - origin.top,
    bottom: box.bottom - origin.top,
    centre: box.left + box.width / 2 - origin.left,
    below: box.top - viewport.top < 56,
  };
}

/**
 * Select part of a reply and "Reply" offers itself over it; taking it opens a
 * pill for an optional comment, and the two join the message as one pill at the
 * caret. Passages, and whole replies being answered, stay marked while the
 * message holds them. Hangs from a mark in the thread's column, so it scrolls
 * with the text.
 */
export const ReplyAnnotator = memo(function ReplyAnnotator({
  paneId,
  layer,
  active,
  ranges,
  held,
  quoted,
  onAdd,
}: {
  paneId: string;
  /** The thread's column: what can be annotated, and what the overlay is placed in. */
  layer: HTMLElement | null;
  active: boolean;
  /** Where each quoted text came from. */
  ranges: QuotedRanges;
  /** The texts undo can still bring back; the rest are forgotten. */
  held: readonly string[];
  /** The texts the message has now. */
  quoted: readonly string[];
  onAdd: (passage: SelectedPassage) => void;
}) {
  const [offer, setOffer] = useState<Passage | undefined>(undefined);
  const [composing, setComposing] = useState<Passage | undefined>(undefined);
  const [note, setNote] = useState("");
  const pillRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Offered once a selection is made, not while it's still being dragged out.
  useEffect(() => {
    if (!layer || !active) return;
    let frame = 0;
    const settle = (event: Event) => {
      // Not the button or the pill themselves.
      if (event.target instanceof Element && event.target.closest(".annotate-offer, .annotate-pill") !== null) return;
      cancelAnimationFrame(frame);
      // The selection is final only after the pointer's own handling.
      frame = requestAnimationFrame(() => setOffer(selectedPassage(layer)));
    };
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (event.shiftKey || event.key === "Shift") settle(event);
    };
    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) setOffer(undefined);
    };
    layer.addEventListener("pointerup", settle);
    layer.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      cancelAnimationFrame(frame);
      layer.removeEventListener("pointerup", settle);
      layer.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [layer, active]);

  const commit = () => {
    if (composing === undefined) return;
    const said = note.trim();
    rememberRange(ranges, composing.text, composing.range);
    onAdd({ text: composing.text, ...(said ? { note: said } : {}), focus: active });
    setComposing(undefined);
    setNote("");
  };
  const cancel = () => {
    setComposing(undefined);
    setNote("");
  };

  // Clicking away keeps the passage: "Reply" already said so.
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    if (composing === undefined) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && pillRef.current?.contains(event.target)) return;
      commitRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [composing]);

  // Leaving the tab keeps it too.
  useEffect(() => {
    if (!active) {
      commitRef.current();
      setOffer(undefined);
    }
  }, [active]);

  useLayoutEffect(() => {
    if (composing !== undefined) inputRef.current?.focus();
  }, [composing]);

  // What the message quotes, and the passage being commented on, stay marked.
  useEffect(() => {
    for (const text of ranges.keys()) if (!held.includes(text) && !quoted.includes(text)) ranges.delete(text);
    paintPane(paneId, [...quoted.flatMap((text) => ranges.get(text) ?? []), ...(composing !== undefined ? [composing.range] : [])]);
  }, [held, quoted, composing, paneId, ranges]);
  useEffect(() => () => paintPane(paneId, []), [paneId]);

  const take = () => {
    if (offer === undefined) return;
    setComposing(offer);
    setOffer(undefined);
    setNote("");
    window.getSelection()?.removeAllRanges();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // The pill's keys are its own, not the thread's or the app's.
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
    }
  };

  // Measured only with something to place: every open chat renders this, hidden ones too.
  if (!layer || (offer === undefined && composing === undefined)) return null;
  const width = layer.clientWidth;
  const clampX = (x: number, half: number) => Math.min(Math.max(x, half + 4), width - half - 4);
  const at = composing !== undefined
    ? { left: clampX(composing.centre, Math.min(180, width / 2 - 4)), top: composing.below ? composing.bottom : composing.top }
    : { left: clampX(offer!.centre, 44), top: offer!.below ? offer!.bottom : offer!.top };

  return (
    <>
      {/* The mark scrolls with the text and the button and pill hang from it, outside the thread: its mask makes it
          a layer of its own, where glass would be drawn over the sharp words instead of in their place. */}
      <span aria-hidden="true" className="annotate-anchor" style={at} />
      {createPortal(
        <>
        {offer !== undefined && composing === undefined && (
          <ItemButton
            kind="trigger"
            className="annotate-offer"
            data-below={offer.below ? "true" : "false"}
            onClick={take}
            // Keeps the selection while the button is pressed.
            onMouseDown={(event) => event.preventDefault()}
          >
            <Reply size={14} />
            Reply
          </ItemButton>
        )}
        {composing !== undefined && (
          <form
            className="annotate-pill"
            data-below={composing.below ? "true" : "false"}
            onSubmit={(event) => {
              event.preventDefault();
              commit();
            }}
            ref={pillRef}
          >
            <TextField
              inline
              aria-label="Comment on this passage"
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Add a comment…"
              ref={inputRef}
              value={note}
            />
            <SendButton aria-label="Add to message" title="Add to message (Enter)" type="submit" />
          </form>
        )}
        </>,
        layer.closest(".chat") ?? layer,
      )}
    </>
  );
});
