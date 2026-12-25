// What's typed into `klein chat`'s input box, and the edits keys make to it.
// Plain values in, plain values out, so the keys can be tested without a
// terminal.

export interface EditorState {
  readonly text: string;
  /** Caret position, in UTF-16 units into `text`. */
  readonly cursor: number;
}

export const EMPTY: EditorState = { text: "", cursor: 0 };

export function at(text: string, cursor = text.length): EditorState {
  return { text, cursor: Math.max(0, Math.min(cursor, text.length)) };
}

export function insert(state: EditorState, input: string): EditorState {
  const text = state.text.slice(0, state.cursor) + input + state.text.slice(state.cursor);
  return { text, cursor: state.cursor + input.length };
}

/** One code point back: an emoji is one keypress, not two. */
function previousIndex(text: string, index: number): number {
  if (index <= 0) return 0;
  const code = text.charCodeAt(index - 1);
  return code >= 0xdc00 && code <= 0xdfff && index >= 2 ? index - 2 : index - 1;
}

function nextIndex(text: string, index: number): number {
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff && index + 1 < text.length ? index + 2 : index + 1;
}

export function backspace(state: EditorState): EditorState {
  if (state.cursor === 0) return state;
  const from = previousIndex(state.text, state.cursor);
  return { text: state.text.slice(0, from) + state.text.slice(state.cursor), cursor: from };
}

export function deleteForward(state: EditorState): EditorState {
  if (state.cursor >= state.text.length) return state;
  return { text: state.text.slice(0, state.cursor) + state.text.slice(nextIndex(state.text, state.cursor)), cursor: state.cursor };
}

export function left(state: EditorState): EditorState {
  return { ...state, cursor: previousIndex(state.text, state.cursor) };
}

export function right(state: EditorState): EditorState {
  return { ...state, cursor: nextIndex(state.text, state.cursor) };
}

const WORD = /[\p{L}\p{N}_]/u;

export function wordLeft(state: EditorState): EditorState {
  let index = state.cursor;
  while (index > 0 && !WORD.test(state.text[index - 1]!)) index -= 1;
  while (index > 0 && WORD.test(state.text[index - 1]!)) index -= 1;
  return { ...state, cursor: index };
}

export function wordRight(state: EditorState): EditorState {
  let index = state.cursor;
  while (index < state.text.length && !WORD.test(state.text[index]!)) index += 1;
  while (index < state.text.length && WORD.test(state.text[index]!)) index += 1;
  return { ...state, cursor: index };
}

/** Ctrl+W, Alt+Backspace: the word before the caret, with the spaces after it. */
export function deleteWordBefore(state: EditorState): EditorState {
  const to = wordLeft(state).cursor;
  return { text: state.text.slice(0, to) + state.text.slice(state.cursor), cursor: to };
}

export function deleteWordAfter(state: EditorState): EditorState {
  const to = wordRight(state).cursor;
  return { text: state.text.slice(0, state.cursor) + state.text.slice(to), cursor: state.cursor };
}

function lineStartOf(text: string, cursor: number): number {
  return text.lastIndexOf("\n", cursor - 1) + 1;
}

function lineEndOf(text: string, cursor: number): number {
  const end = text.indexOf("\n", cursor);
  return end < 0 ? text.length : end;
}

export function lineStart(state: EditorState): EditorState {
  return { ...state, cursor: lineStartOf(state.text, state.cursor) };
}

export function lineEnd(state: EditorState): EditorState {
  return { ...state, cursor: lineEndOf(state.text, state.cursor) };
}

/** Ctrl+U: the line up to the caret (or, at its start, the line break before it). */
export function killToLineStart(state: EditorState): EditorState {
  const start = lineStartOf(state.text, state.cursor);
  const from = start === state.cursor && start > 0 ? start - 1 : start;
  return { text: state.text.slice(0, from) + state.text.slice(state.cursor), cursor: from };
}

/** Ctrl+K: the rest of the line (or, at its end, the line break after it). */
export function killToLineEnd(state: EditorState): EditorState {
  const end = lineEndOf(state.text, state.cursor);
  const to = end === state.cursor && end < state.text.length ? end + 1 : end;
  return { text: state.text.slice(0, state.cursor) + state.text.slice(to), cursor: state.cursor };
}

/** Up a line, keeping the column; undefined on the first line (where ↑ means history). */
export function up(state: EditorState): EditorState | undefined {
  const start = lineStartOf(state.text, state.cursor);
  if (start === 0) return undefined;
  const column = state.cursor - start;
  const previousStart = lineStartOf(state.text, start - 1);
  return { ...state, cursor: Math.min(previousStart + column, start - 1) };
}

/** Down a line, keeping the column; undefined on the last line. */
export function down(state: EditorState): EditorState | undefined {
  const end = lineEndOf(state.text, state.cursor);
  if (end === state.text.length) return undefined;
  const column = state.cursor - lineStartOf(state.text, state.cursor);
  const nextEnd = lineEndOf(state.text, end + 1);
  return { ...state, cursor: Math.min(end + 1 + column, nextEnd) };
}

/** Replace `text[start, end)` and put the caret after what went in. */
export function replaceRange(state: EditorState, start: number, end: number, value: string): EditorState {
  return { text: state.text.slice(0, start) + value + state.text.slice(end), cursor: start + value.length };
}

/** Pasted text, its line breaks as the box keeps them. */
export function normalizePaste(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, "  ");
}
