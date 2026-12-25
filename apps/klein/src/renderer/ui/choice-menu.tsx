// The composer's menus: a short list by the word it changes. A row that holds
// more opens beside it. The focus stays in one field, so typing always finds.

import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { useMenuPlacement } from "../composer-extras.js";
import { ItemButton, TextField } from "../controls.js";
import { focusComposer, useDismiss } from "../hooks.js";
import { Check, ChevronRight, Pin, PinOff } from "../icons/index.js";
import { shortcutLabel } from "../shortcuts.js";

export interface Choice {
  key: string;
  name: ReactNode;
  /** A 14px mark before the name. */
  lead?: ReactNode;
  /** The name as plain text: what typing finds and a screen reader says. */
  text: string;
  /** At the row's end, quiet: a word or two. */
  hint?: ReactNode;
  title?: string | undefined;
  selected?: boolean;
  disabled?: boolean;
  /** Starts a new group. */
  apart?: boolean;
  /** Stays open after a pick, for one that only toggles or copies. */
  stay?: boolean;
  /** Can be kept at the top of the list: a pin at the row's end does it, and Alt+P. */
  pin?: { on: boolean; toggle: () => void; /** Among the pinned, where a mark would say nothing. */ unmarked?: boolean } | undefined;
  /** Opens beside the row instead of being picked. */
  items?: readonly Choice[];
  run?: () => void;
}

type CloseTo = "prompt" | "back" | "nowhere";

/** Open or not, and where the focus goes after: on to the prompt after a pick, else back where it was. */
export function useChoice() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const from = useRef<Element | null>(null);
  const returning = useRef(0);
  const close = useCallback((to: CloseTo = "back") => {
    setOpen(false);
    if (to === "nowhere") return;
    const back = from.current;
    returning.current = requestAnimationFrame(() => {
      if (to === "back" && back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus();
      else focusComposer();
    });
  }, []);
  const show = useCallback(() => {
    // Opened again before the focus was back: it stays here.
    cancelAnimationFrame(returning.current);
    from.current = document.activeElement;
    setOpen(true);
  }, []);
  useDismiss(open, wrapRef, useCallback((how) => close(how === "key" ? "back" : "nowhere"), [close]));
  return { wrapRef, open, show, close };
}

/** Where the pointer is heading for what opened beside a row, crossing others on the way. */
const HEADING_THERE = 160;
const GAP = 4;
const EDGE = 12;

const startAt = (items: readonly Choice[]) => (items.find((item) => item.selected === true) ?? items.find((item) => item.disabled !== true))?.key ?? null;

export function ChoiceMenu({ wrapRef, label, items, close, align = "start", search, note }: {
  wrapRef: RefObject<HTMLDivElement>;
  label: string;
  items: readonly Choice[];
  close: (to?: CloseTo) => void;
  /** Which edge of its button it keeps to: "end" for one at the right. */
  align?: "start" | "end";
  /** Shows the field, and finds the rows for what's typed. Without it, typing jumps to a row. */
  search?: { placeholder: string; empty: string; onQuery: (query: string) => void } | undefined;
  /** A line under the rows, when something keeps them from being picked. */
  note?: string | undefined;
}) {
  const id = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const besideRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(true, wrapRef, menuRef, align);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(() => startAt(items));
  // The row that is open, and the current one inside it once the keyboard or pointer is there.
  const [parent, setParent] = useState<string | null>(null);
  const [inner, setInner] = useState<string | null>(null);
  const [height, setHeight] = useState<number>();
  const pointer = useRef<{ x: number; y: number }>();
  const waiting = useRef<ReturnType<typeof setTimeout>>();

  const at = Math.max(0, items.findIndex((item) => item.key === cursor));
  const current = items[at];
  const opened = items.find((item) => item.key === parent && item.disabled !== true)?.items;
  const innerAt = opened?.findIndex((item) => item.key === inner) ?? -1;
  const active = opened !== undefined && innerAt >= 0 ? opened[innerAt] : current;

  const enter = (item: Choice, inside: boolean) => {
    clearTimeout(waiting.current);
    setCursor(item.key);
    setParent(item.items !== undefined ? item.key : null);
    setInner(inside && item.items !== undefined ? startAt(item.items) : null);
  };
  const pick = (item: Choice | undefined) => {
    if (item === undefined || item.disabled === true) return;
    if (item.items !== undefined) return enter(item, true);
    if (item.stay !== true) close("prompt");
    item.run?.();
  };
  const type = (next: string) => {
    if (search === undefined) {
      // Another letter goes on with the word, or starts a new one.
      const starts = (text: string) => items.find((item) => item.text.toLowerCase().startsWith(text.toLowerCase()));
      const word = starts(next) !== undefined ? next : next.slice(-1);
      setQuery(word);
      const found = starts(word);
      if (found !== undefined && word !== "") setCursor(found.key);
      return;
    }
    // The field stays under the eye while rows come and go.
    if (query === "") setHeight(listRef.current?.offsetHeight);
    setQuery(next);
    setParent(null);
    setInner(null);
    setCursor(null);
    search.onQuery(next);
    listRef.current?.scrollTo({ top: 0 });
  };
  const step = (by: number) => {
    const list = innerAt >= 0 ? opened! : items;
    const from = innerAt >= 0 ? innerAt : at;
    for (let tried = 1; tried <= list.length; tried++) {
      const next = list[(((from + by * tried) % list.length) + list.length) % list.length]!;
      if (next.disabled === true) continue;
      if (innerAt >= 0) setInner(next.key);
      else enter(next, false);
      return;
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const plain = query === "" || search === undefined;
    if (event.key === "ArrowDown") step(1);
    else if (event.key === "ArrowUp") step(-1);
    else if (event.key === "ArrowRight" && innerAt < 0 && current?.items !== undefined && current.disabled !== true) enter(current, true);
    else if (event.key === "ArrowLeft" && innerAt >= 0) setInner(null);
    else if (event.key === "Enter" || (event.key === " " && plain)) pick(active);
    // With Option held a Mac types "π" there, so then it goes by the key's place.
    else if (event.altKey && active?.pin !== undefined && (event.key.toLowerCase() === "p" || (event.code === "KeyP" && !/^[a-z]$/i.test(event.key)))) active.pin.toggle();
    else if (event.key === "Tab") close();
    else if (event.key === "Escape" && query !== "" && search !== undefined) {
      event.stopPropagation();
      type("");
      setHeight(undefined);
      setCursor(null);
    } else return;
    event.preventDefault();
  };

  useLayoutEffect(() => () => clearTimeout(waiting.current), []);
  // Where the pointer last was, on its way here too: noted after the rows have compared with it.
  useLayoutEffect(() => {
    const note = (event: globalThis.PointerEvent) => { pointer.current = { x: event.clientX, y: event.clientY }; };
    window.addEventListener("pointermove", note);
    return () => window.removeEventListener("pointermove", note);
  }, []);
  useLayoutEffect(() => {
    menuRef.current?.querySelectorAll('[data-active="true"]').forEach((row) => row.scrollIntoView({ block: "nearest" }));
  }, [active?.key]);

  // Beside its row, moved only as far as it takes to stay in the pane.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const beside = besideRef.current;
    const row = menu?.querySelector('[data-open="true"]');
    if (menu == null || beside === null || row == null) return;
    const pane = menu.closest(".panes")?.getBoundingClientRect() ?? { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
    const box = menu.getBoundingClientRect();
    beside.style.maxHeight = `${pane.bottom - pane.top - 2 * EDGE}px`;
    const { offsetWidth: width, offsetHeight: tall } = beside;
    const right = box.right + GAP;
    const left = box.left - GAP - width;
    const x = right + width <= pane.right - EDGE ? right : left >= pane.left + EDGE ? left : pane.right - EDGE - width;
    const lowest = Math.min(box.bottom, pane.bottom - EDGE) - tall;
    const y = Math.max(pane.top + EDGE, Math.min(row.getBoundingClientRect().top - 5, lowest));
    beside.style.left = `${x - box.left}px`;
    beside.style.top = `${y - box.top}px`;
  }, [parent, opened, placement]);

  const row = (item: Choice, inside: boolean) => (
    <ItemButton
      kind="row"
      aria-description={item.pin?.on === true ? "Pinned" : undefined}
      aria-disabled={item.disabled}
      aria-keyshortcuts={item.pin !== undefined ? "Alt+P" : undefined}
      aria-label={item.items !== undefined ? `${item.text}, opens a list` : undefined}
      aria-selected={item.selected === true}
      className="menu-item choice"
      data-active={item === active}
      data-apart={item.apart}
      data-open={!inside && item.key === parent && opened !== undefined}
      id={`${id}-${item.key}`}
      key={item.key}
      role="option"
      tabIndex={-1}
      title={item.title}
      onClick={() => pick(item)}
      onPointerMove={(event: PointerEvent) => {
        // Rows that slide under a resting pointer don't take the cursor.
        const was = pointer.current;
        if (was === undefined || (was.x === event.clientX && was.y === event.clientY)) return;
        if (inside) {
          clearTimeout(waiting.current);
          if (item.disabled !== true) setInner(item.key);
          return;
        }
        if (item.key === parent) {
          clearTimeout(waiting.current);
          return setInner(null);
        }
        if (item.disabled === true || item === current) return;
        if (opened === undefined) return enter(item, false);
        clearTimeout(waiting.current);
        waiting.current = setTimeout(() => enter(item, false), event.clientX > was.x ? HEADING_THERE : 0);
      }}
    >
      {item.lead !== undefined && <span className="choice-lead">{item.lead}</span>}
      <span className="choice-name">{item.name}</span>
      {item.hint !== undefined && <span className="choice-hint">{item.hint}</span>}
      {item.items !== undefined && <ChevronRight aria-hidden="true" className="choice-more" size={12} />}
      {item.pin === undefined ? item.selected === true && item.items === undefined && <Check aria-hidden="true" className="choice-check" size={14} /> : (
        // One place for both: the tick, or that it's pinned, and under the pointer the pin to press.
        <span
          aria-hidden="true"
          className="choice-pin"
          data-on={item.pin.on}
          title={`${item.pin.on ? "Unpin" : "Pin"}  ${shortcutLabel("Alt+P")}`}
          onClick={(event) => {
            event.stopPropagation();
            item.pin!.toggle();
          }}
        >
          {item.selected === true ? <Check className="choice-check" size={14} /> : item.pin.on && item.pin.unmarked !== true && <Pin size={12} />}
          {item.pin.on ? <PinOff className="choice-pin-press" size={14} /> : <Pin className="choice-pin-press" size={14} />}
        </span>
      )}
    </ItemButton>
  );

  return (
    <div
      className="choices"
      data-search={search !== undefined}
      data-align={align}
      data-side={placement?.side ?? "above"}
      // The field keeps the focus.
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      }}
      ref={menuRef}
      style={placement !== undefined ? { ...placement.style, maxHeight: undefined } : undefined}
    >
      <div className="menu choice-panel" style={{ maxHeight: placement?.style.maxHeight }}>
        <TextField
          inline
          aria-activedescendant={active !== undefined ? `${id}-${active.key}` : undefined}
          aria-autocomplete="list"
          aria-controls={opened !== undefined ? `${id} ${id}-beside` : id}
          aria-expanded="true"
          aria-label={label}
          autoFocus
          className={search !== undefined ? "choice-search" : "choice-search choice-search-unseen"}
          placeholder={search?.placeholder}
          role="combobox"
          value={query}
          onChange={(event) => type(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div aria-label={label} className="choice-list" id={id} ref={listRef} role="listbox" style={query !== "" ? { height } : undefined} tabIndex={-1}>
          {items.map((item) => row(item, false))}
          {items.length === 0 && <span className="choice-note" role="status">{search?.empty}</span>}
        </div>
        {note !== undefined && <span className="choice-note" role="note">{note}</span>}
      </div>
      {opened !== undefined && (
        <div aria-label={current?.text} className="menu choice-panel choice-beside choice-list" id={`${id}-beside`} key={parent} ref={besideRef} role="listbox" tabIndex={-1}>
          {opened.map((item) => row(item, true))}
        </div>
      )}
    </div>
  );
}
