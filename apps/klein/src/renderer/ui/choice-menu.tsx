// The composer's menus: a short list by the word it changes. One that holds
// more than a list has tabs at its foot, which change what it lists in place.
// The focus stays in one field, so typing always finds.

import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { useMenuPlacement } from "../composer-extras.js";
import { ItemButton, TextField } from "../controls.js";
import { focusComposer, useDismiss } from "../hooks.js";
import { Check, Pin, PinOff } from "../icons/index.js";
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
  /** Whose it is, where the mark before the name says so. */
  by?: string | undefined;
  run?: () => void;
}

/** What else the menu can list, as a word or a mark at its foot. */
export interface ChoiceTab {
  key: string;
  name: ReactNode;
  /** The name as plain text. */
  text: string;
  title?: string | undefined;
  tone?: "warning" | "error" | undefined;
  /** Nothing in it can be picked now. */
  quiet?: boolean;
  /** Stands at the far end: about the chat, not one more list of the same. */
  end?: boolean;
  /** Not seen beside what is listed now, but the arrows still get to it. */
  away?: boolean;
}

export interface ChoiceTabs {
  label: string;
  tabs: readonly ChoiceTab[];
  /** The one listed; null for what the menu opens with. */
  at: string | null;
  onChange: (key: string | null) => void;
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

const startAt = (items: readonly Choice[]) => items.find((item) => item.selected === true) ?? items.find((item) => item.disabled !== true) ?? items[0];

export function ChoiceMenu({ wrapRef, label, items, close, align = "start", search, tabs, note }: {
  wrapRef: RefObject<HTMLDivElement>;
  label: string;
  items: readonly Choice[];
  close: (to?: CloseTo) => void;
  /** Which edge of its button it keeps to: "end" for one at the right. */
  align?: "start" | "end";
  /** Shows the field, and finds the rows for what's typed. Without it, typing jumps to a row. */
  search?: { placeholder: string; empty: string; onQuery: (query: string) => void } | undefined;
  tabs?: ChoiceTabs | undefined;
  /** A line under the rows, when something keeps them from being picked. */
  note?: string | undefined;
}) {
  const id = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(true, wrapRef, menuRef, align);
  const [query, setQuery] = useState("");
  // Null until something moves it: then it is the row in use, also once that is listed a moment later.
  const [cursor, setCursor] = useState<string | null>(null);
  const [height, setHeight] = useState<number>();
  const pointer = useRef<{ x: number; y: number }>();

  const finding = search !== undefined && query !== "";
  const active = items.find((item) => item.key === cursor) ?? (finding ? items[0] : startAt(items));

  const pick = (item: Choice | undefined) => {
    if (item === undefined || item.disabled === true) return;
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
    else if (next === "") setHeight(undefined);
    setQuery(next);
    setCursor(null);
    search.onQuery(next);
    listRef.current?.scrollTo({ top: 0 });
  };
  const step = (by: number) => {
    const from = active === undefined ? -1 : items.indexOf(active);
    for (let tried = 1; tried <= items.length; tried++) {
      const next = items[(((from + by * tried) % items.length) + items.length) % items.length]!;
      if (next.disabled === true) continue;
      setCursor(next.key);
      return;
    }
  };
  const turnTo = (key: string | null) => {
    if (finding) type("");
    setCursor(null);
    tabs?.onChange(key);
  };
  const turn = (by: number) => {
    const all = [null, ...tabs!.tabs.map(({ key }) => key)];
    turnTo(all[(all.indexOf(tabs!.at) + by + all.length) % all.length]!);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") step(1);
    else if (event.key === "ArrowUp") step(-1);
    else if (tabs !== undefined && query === "" && (event.key === "ArrowRight" || event.key === "ArrowLeft")) turn(event.key === "ArrowRight" ? 1 : -1);
    else if (event.key === "Enter" || (event.key === " " && !finding)) pick(active);
    // With Option held a Mac types "π" there, so then it goes by the key's place.
    else if (event.altKey && active?.pin !== undefined && (event.key.toLowerCase() === "p" || (event.code === "KeyP" && !/^[a-z]$/i.test(event.key)))) active.pin.toggle();
    else if (event.key === "Tab") close();
    else if (event.key === "Escape" && finding) {
      event.stopPropagation();
      type("");
    } else return;
    event.preventDefault();
  };

  // Where the pointer last was, on its way here too: noted after the rows have compared with it.
  useLayoutEffect(() => {
    const note = (event: globalThis.PointerEvent) => { pointer.current = { x: event.clientX, y: event.clientY }; };
    window.addEventListener("pointermove", note);
    return () => window.removeEventListener("pointermove", note);
  }, []);
  useLayoutEffect(() => {
    menuRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active?.key]);

  const row = (item: Choice) => (
    <ItemButton
      kind="row"
      aria-description={[item.by, item.pin?.on === true && "Pinned"].filter(Boolean).join(", ") || undefined}
      aria-disabled={item.disabled}
      aria-keyshortcuts={item.pin !== undefined ? "Alt+P" : undefined}
      aria-selected={item.selected === true}
      className="menu-item choice"
      data-active={item === active}
      data-apart={item.apart}
      id={`${id}-${item.key}`}
      key={item.key}
      role="option"
      tabIndex={-1}
      title={[item.by, item.title].filter(Boolean).join("\n") || undefined}
      onClick={() => pick(item)}
      onPointerMove={(event: PointerEvent) => {
        // Rows that slide under a resting pointer don't take the cursor.
        const was = pointer.current;
        if (was === undefined || (was.x === event.clientX && was.y === event.clientY)) return;
        if (item.disabled !== true) setCursor(item.key);
      }}
    >
      {item.lead !== undefined && <span className="choice-lead">{item.lead}</span>}
      <span className="choice-name">{item.name}</span>
      {item.hint !== undefined && <span className="choice-hint">{item.hint}</span>}
      {item.pin === undefined ? item.selected === true && <Check aria-hidden="true" className="choice-check" size={14} /> : (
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
          aria-controls={id}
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
        <div aria-label={label} className="choice-list" id={id} ref={listRef} role="listbox" style={finding ? { height } : undefined} tabIndex={-1}>
          {items.map(row)}
          {items.length === 0 && <span className="choice-note" role="status">{search?.empty}</span>}
        </div>
        {note !== undefined && <span className="choice-note" role="note">{note}</span>}
        {tabs !== undefined && (
          <div aria-label={tabs.label} className="choice-tabs" data-at={tabs.at !== null && !finding ? "" : undefined} role="tablist">
            {tabs.tabs.map((tab) => {
              const on = tab.key === tabs.at && !finding;
              return (
                <ItemButton
                  kind="tile"
                  aria-controls={id}
                  aria-label={tab.text}
                  aria-selected={on}
                  className="choice-tab"
                  data-away={tab.away || undefined}
                  data-end={tab.end || undefined}
                  data-quiet={tab.quiet || undefined}
                  data-tone={tab.tone}
                  key={tab.key}
                  role="tab"
                  tabIndex={-1}
                  title={tab.title ?? tab.text}
                  // Pressed again, it goes back to what the menu opened with.
                  onClick={() => turnTo(on ? null : tab.key)}
                >
                  {tab.name}
                </ItemButton>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
