/**
 * CodeMirror and its Vim keymap, which only the composer's Vim mode uses. The
 * packaged renderer loads this on demand (see vim-engine.lazy.ts and the
 * renderer build in build.mjs), so the app starts without parsing it.
 */
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Compartment, EditorState, RangeSet, RangeValue, StateField, Transaction, type TransactionSpec } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, placeholder, WidgetType } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, insertNewline } from "@codemirror/commands";
import { getCM, Vim, vim } from "@replit/codemirror-vim";
import type { MentionRange } from "../shared/mentions.js";
import type { InlineReference } from "../shared/references.js";
import { isPassage, outsidePassages, passageParts } from "../shared/passages.js";
import { mentionClass, MentionIcon } from "./mention-chip.js";

/** Keep the suggestion out of the document, selection, clipboard and undo history. */
class Completion extends WidgetType {
  constructor(readonly suffix: string) { super(); }
  eq(other: Completion) { return other.suffix === this.suffix; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "composer-completion";
    span.setAttribute("aria-hidden", "true");
    span.append(this.suffix);
    const key = document.createElement("kbd");
    key.textContent = "Tab";
    span.append(key);
    return span;
  }
}

function completion(suffix: string) {
  const widget = Decoration.widget({ widget: new Completion(suffix), side: 1 });
  return EditorView.decorations.of((view) => Decoration.set([widget.range(view.state.doc.length)]));
}

const glyphs = new WeakMap<HTMLElement, Root>();

/** The icon over a mention's "@", which stays in the document, so motions and the cursor count it. */
class MentionGlyph extends WidgetType {
  constructor(readonly reference: InlineReference) { super(); }
  eq(other: MentionGlyph) { return other.reference === this.reference; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "mention-glyph";
    span.setAttribute("aria-hidden", "true");
    const root = createRoot(span);
    root.render(createElement(MentionIcon, { reference: this.reference, size: 14 }));
    glyphs.set(span, root);
    return span;
  }
  override destroy(dom: HTMLElement) {
    const root = glyphs.get(dom);
    glyphs.delete(dom);
    // Not while React may be rendering the composer this belongs to.
    if (root !== undefined) queueMicrotask(() => root.unmount());
  }
}

class Passage extends RangeValue {
  // What's typed beside it isn't in it.
  override startSide = 1;
  override endSide = -1;
}

/** Quoted passages in the document, which Vim's motions and operators take whole. */
const passages = StateField.define<RangeSet<Passage>>({
  create: () => RangeSet.empty,
  update: (current, transaction) => current.map(transaction.changes),
});

function passagesIn(set: RangeSet<Passage>): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  for (const cursor = set.iter(); cursor.value !== null; cursor.next()) found.push({ start: cursor.from, end: cursor.to });
  return found;
}

/**
 * Keeps a passage one thing: an edit that would cut into it takes all of it,
 * what's put into it goes after it, and the cursor passes over it.
 */
function whole(transaction: Transaction): TransactionSpec | readonly TransactionSpec[] {
  const held = transaction.startState.field(passages, false);
  if (held === undefined || held.size === 0 || (!transaction.docChanged && transaction.selection === undefined)) return transaction;
  const spans = passagesIn(held);
  const edits: { from: number; to: number; insert: string }[] = [];
  transaction.changes.iterChanges((from, to, _fromB, _toB, insert) => edits.push({ from, to, insert: insert.toString() }));
  const [only] = edits;
  if (edits.length === 1 && only!.from === only!.to) {
    const into = spans.find((span) => only!.from > span.start && only!.from < span.end);
    if (into !== undefined) {
      return {
        changes: { from: into.end, insert: only!.insert },
        selection: { anchor: into.end + only!.insert.length },
        scrollIntoView: true,
      };
    }
  }
  const remains: { from: number; to: number }[] = [];
  const left: { start: number; end: number }[] = [];
  for (const { start, end } of spans) {
    const cuts = edits.filter((edit) => edit.from < end && edit.to > start);
    if (cuts.length === 0) {
      left.push({ start: transaction.changes.mapPos(start, 1), end: transaction.changes.mapPos(end, -1) });
      continue;
    }
    let at = start;
    for (const cut of [...cuts, { from: end, to: end }]) {
      if (cut.from > at) remains.push({ from: transaction.changes.mapPos(at, 1), to: transaction.changes.mapPos(cut.from, -1) });
      at = Math.max(at, cut.to);
    }
  }
  if (remains.length > 0) return [transaction, { changes: remains, sequential: true }];
  const { main, ranges } = transaction.newSelection;
  if (ranges.length > 1 || !main.empty) return transaction;
  const before = transaction.changes.mapPos(transaction.startState.selection.main.head);
  const outside = outsidePassages(left, { start: before, end: before }, { start: main.head, end: main.head });
  return outside === undefined ? transaction : [transaction, { selection: { anchor: outside.start }, sequential: true }];
}

function chipDecorations({ start, end, reference }: MentionRange) {
  if (!isPassage(reference)) {
    return [
      Decoration.mark({ class: mentionClass(end - start) }).range(start, end),
      Decoration.mark({ class: "mention-at" }).range(start, start + 1),
      // Between the "@" and the name, so it falls inside the chip.
      Decoration.widget({ widget: new MentionGlyph(reference), side: -1 }).range(start + 1),
    ];
  }
  const { close, arrow } = passageParts(reference);
  return [
    Decoration.mark({ class: "mention mention-passage" }).range(start, end),
    ...[0, close, ...(arrow !== undefined ? [arrow] : [])].map((mark) =>
      Decoration.mark({ class: "mention-at" }).range(start + mark, start + mark + 1)),
    ...(arrow !== undefined ? [
      Decoration.widget({ widget: new MentionGlyph(reference), side: -1 }).range(start + arrow + 1),
      Decoration.mark({ class: "mention-note" }).range(start + arrow + 1, end),
    ] : []),
  ];
}

/**
 * The ranges are for the text as it is now. An edit is drawn before the
 * composer can find the mentions again, so they move with it: left where they
 * were, a sent (emptied) prompt would have chips past its end, which throws.
 */
function mentions(ranges: readonly MentionRange[], openPassage: (start: number, pill: DOMRect) => void) {
  const chips = Decoration.set(ranges.flatMap(chipDecorations), true);
  const held = RangeSet.of(ranges.filter(({ reference }) => isPassage(reference)).map(({ start, end }) => new Passage().range(start, end)));
  const chipAt = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>(".mention") : null);
  return [
    StateField.define({
      create: () => chips,
      update: (current, transaction) => current.map(transaction.changes),
      provide: (field) => EditorView.decorations.from(field),
    }),
    passages.init(() => held),
    EditorState.transactionFilter.of(whole),
    EditorView.domEventHandlers({
      // A chip is pressed like a button; the caret goes around it.
      mousedown: (event) => event.button === 0 && chipAt(event) !== null,
      click: (event, view) => {
        const chip = chipAt(event);
        if (chip === null || !chip.classList.contains("mention-passage")) return false;
        const at = view.posAtDOM(chip);
        const span = passagesIn(view.state.field(passages)).find(({ start, end }) => at >= start && at < end);
        if (span !== undefined) openPassage(span.start, chip.getBoundingClientRect());
        return span !== undefined;
      },
    }),
  ];
}

export const vimEngine = {
  completion,
  mentions,
  Compartment,
  EditorState,
  Transaction,
  drawSelection,
  EditorView,
  keymap,
  placeholder,
  defaultKeymap,
  history,
  historyKeymap,
  insertNewline,
  getCM,
  Vim,
  vim,
};

export type VimEngine = typeof vimEngine;
