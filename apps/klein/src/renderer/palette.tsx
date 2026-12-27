import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Pin, RefreshCw, Search } from "./icons/index.js";
import { Button, ItemButton, TextField } from "./controls.js";
import { Dialog } from "./dialog.js";
import type { Attention } from "./attention.js";
import { AttentionBadge } from "./attention-badge.js";
import { usePaletteUpdate } from "./palette-update.js";
import { rankPalette } from "./palette-rank.js";
import { Facts } from "./facts.js";
import { searchIcon } from "./menu-icons.js";

export interface PaletteAction {
  id: string;
  group: string;
  label: string;
  hint?: string;
  /** Searched with the label at a lower weight, e.g. the chat's project name. */
  keywords?: string;
  /** The chat a row opens, so a content hit doesn't repeat a title match. */
  chatId?: string;
  /** A project color; null keeps the slot with a neutral dot (project not found). */
  swatch?: string | null;
  /** Why the chat needs the user, badged as it is on its tab. */
  badge?: Attention;
  pinned?: boolean;
  run: () => void;
}

/** What the palette opens on, before anything is typed. */
const START_GROUPS = new Set(["Needs you", "Open chats", "Recent chats", "Recently closed"]);

/** Enough chats to fill the opening list by themselves. */
const START_ROWS = 6;

/** Rows PageUp and PageDown move by. */
const PAGE = 8;

function PaletteIcon({ group, label }: { group: string; label: string }) {
  const Icon = searchIcon(group, label);
  return <Icon className="palette-icon" size={16} />;
}

export function CommandPalette({
  actions,
  searchContent,
  onClose,
}: {
  actions: PaletteAction[];
  /** Chats whose messages mention the query, as rows; titles are matched here. */
  searchContent?: (query: string) => Promise<PaletteAction[]>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [found, setFound] = useState<{ query: string; actions: PaletteAction[] }>({ query: "", actions: [] });
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  // Where the pointer last really moved: rows scrolling under a resting pointer
  // fire pointer events too, and those mustn't steal the keyboard's row.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  // Scroll the cursor into view only when the user moved it, not when the
  // actions are rebuilt underneath (a streaming agent rebuilds them often).
  const follow = useRef(true);

  // Message text lives in the main process: ask once typing pauses, keep only the latest answer.
  useEffect(() => {
    const needle = query.trim();
    if (searchContent === undefined || needle.length < 3) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void searchContent(needle).then(
        (actions) => live && setFound({ query: needle, actions }),
        // A failed search settles as no hits, so the list doesn't stay on "Searching chats…".
        () => live && setFound({ query: needle, actions: [] }),
      );
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, searchContent]);

  const needle = query.trim();
  const searching = searchContent !== undefined && needle.length >= 3 && found.query !== needle;
  const update = usePaletteUpdate();
  const updateCommand = useMemo<PaletteAction | undefined>(() => update ? {
    id: "cmd-update",
    group: "Commands",
    label: update.label,
    hint: update.hint,
    keywords: "check for updates update Klein install release version " + update.installed,
    run: update.run,
  } : undefined, [update]);
  const sections = useMemo(() => {
    // "Search chats" opens on chats. Commands join as soon as something is typed.
    // With only a few chats there is room for both, chats still on top.
    const chats = needle === "" ? actions.filter((action) => START_GROUPS.has(action.group)) : [];
    const listed = needle !== "" ? actions
      : chats.length >= START_ROWS ? chats : [...chats, ...actions.filter((action) => !START_GROUPS.has(action.group))];
    const titled = rankPalette(needle && updateCommand ? [updateCommand, ...listed] : listed, query);
    const shown = new Set(titled.flatMap((section) => section.items.map((action) => action.chatId)));
    // While the next answer is on its way, a query that only grew keeps the hits it had, so they don't flicker.
    const stale = searching && found.query !== "" && needle.startsWith(found.query);
    const hits = found.query === needle || stale ? found.actions : [];
    const extra = hits.filter((action) => !shown.has(action.chatId));
    // Content hits come ranked by recency and already matched, so they follow the titles as they are.
    return extra.length > 0 ? [...titled, ...rankPalette(extra, "")] : titled;
  }, [actions, found, query, needle, searching, updateCommand]);
  const matches = useMemo(() => sections.flatMap((section) => section.items), [sections]);

  useEffect(() => {
    follow.current = true;
    setCursor(0);
  }, [query]);

  // A shorter list (a tab closed, a chat deleted) mustn't leave the cursor past its end.
  useEffect(() => {
    setCursor((current) => Math.min(current, Math.max(0, matches.length - 1)));
  }, [matches.length]);

  useEffect(() => {
    if (!follow.current) return;
    listRef.current
      ?.querySelector<HTMLElement>('[data-cursor="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor, query]);

  const move = (to: (current: number) => number) => {
    follow.current = true;
    setCursor((current) => Math.max(0, Math.min(matches.length - 1, to(current))));
  };

  const run = (action: PaletteAction | undefined) => {
    if (!action) return;
    if (action !== updateCommand) onClose();
    action.run();
  };

  let index = -1;

  return (
    <Dialog aria-label="Search" surface="palette" onClose={onClose}>
      <div className="palette-input">
        <Search aria-hidden="true" size={16} />
        <TextField
          inline
          aria-activedescendant={matches[cursor] ? `${listId}-${cursor}` : undefined}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded="true"
          aria-label="Search chats, projects and commands"
          autoFocus
          placeholder="Search chats, projects and commands…"
          role="combobox"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            // Home and End edit the query once there is one; with Ctrl they always jump.
            const jump = event.ctrlKey || event.metaKey || query === "";
            if (event.key === "ArrowDown") move((current) => current + 1);
            else if (event.key === "ArrowUp") move((current) => current - 1);
            else if (event.key === "PageDown") move((current) => current + PAGE);
            else if (event.key === "PageUp") move((current) => current - PAGE);
            else if (event.key === "Home" && jump) move(() => 0);
            else if (event.key === "End" && jump) move(() => matches.length - 1);
            else if (event.key === "Enter") run(matches[cursor]);
            // Escape is the dialog's: it closes the palette and hands focus back.
            else return;
            event.preventDefault();
          }}
        />
      </div>
      <div className={matches.length === 0 ? "palette-empty" : "visually-hidden"} role="status">
        {searching ? "Searching chats…" : matches.length === 0 ? "Nothing matches." : matches.length === 1 ? "1 result" : `${matches.length} results`}
      </div>
      <div
        aria-label="Search results"
        className="palette-list"
        id={listId}
        ref={listRef}
        role="listbox"
        onPointerMove={(event) => {
          const last = pointer.current;
          pointer.current = { x: event.clientX, y: event.clientY };
          // The first event only fixes where the pointer rests; a scroll repeats the same spot.
          if (last === null || (last.x === event.clientX && last.y === event.clientY)) return;
          const row = (event.target as Element).closest<HTMLElement>("[data-index]");
          if (row === null) return;
          follow.current = false;
          setCursor(Number(row.dataset["index"]));
        }}
      >
        {sections.map((section) => (
          <div aria-label={section.group} key={section.group} role="group">
            <div aria-hidden="true" className="palette-group">{section.group}</div>
            {section.items.map((action) => {
              index += 1;
              const at = index;
              return (
                // Out of the Tab order: the arrows move through rows, and typing stays in the field.
                <ItemButton
                  kind="row"
                  aria-selected={at === cursor}
                  aria-disabled={action === updateCommand && update?.busy ? true : undefined}
                  className="palette-row"
                  data-cursor={at === cursor ? "true" : "false"}
                  data-index={at}
                  id={`${listId}-${at}`}
                  key={action.id}
                  role="option"
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => run(action)}
                >
                  <span className="palette-lead">
                    {action.swatch !== undefined && (
                      <span
                        className="select-swatch"
                        style={{ background: action.swatch === null ? "var(--muted)" : `var(--p-${action.swatch})` }}
                      />
                    )}
                  </span>
                  <PaletteIcon group={action.group} label={action.label} />
                  <span className="palette-label" title={action.label}>
                    {action.label}
                  </span>
                  {action.pinned && (
                    <span aria-label="Pinned" className="palette-pin" title="Pinned">
                      <Pin size={12} />
                    </span>
                  )}
                  {action.badge !== undefined && <AttentionBadge kind={action.badge} />}
                  {action.hint !== undefined && action.hint !== "" && (
                    <span className="palette-hint" title={action.hint}>
                      <Facts text={action.hint} />
                    </span>
                  )}
                </ItemButton>
              );
            })}
            {section.more > 0 && (
              <div className="palette-more">
                {section.more} more — {query.trim() ? "keep typing to narrow" : "type to search"}
              </div>
            )}
          </div>
        ))}
        {needle === "" && matches.length > 0 && sections.every((section) => START_GROUPS.has(section.group)) && (
          <div className="palette-more">Type to find commands, settings and older chats</div>
        )}
      </div>
      {update && (
        <div className={needle ? "visually-hidden" : "palette-update"}>
          <span role="status" title={update.hint}><Facts text={update.hint} /></span>
          {!needle && (
            <Button
              size="sm"
              variant={update.state === "ready" ? "primary" : "ghost"}
              aria-disabled={update.busy}
              onClick={update.run}
            >
              <RefreshCw className={update.busy ? "spin" : undefined} size={13} />
              {update.label}
            </Button>
          )}
        </div>
      )}
    </Dialog>
  );
}
