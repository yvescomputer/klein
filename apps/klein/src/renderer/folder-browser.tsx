import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  FolderPlus,
  Home,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  Server,
  TriangleAlert,
} from "./icons/index.js";
import { Button, IconButton, ItemButton, TextField } from "./controls.js";
import { Dialog, DialogHeader } from "./dialog.js";
import type { FolderEntry, FolderListing } from "../shared/ipc.js";

/** Breadcrumb segments for a POSIX path; a restricted server's crumbs start at its projects. */
function crumbs(listing: FolderListing): Array<{ label: string; path: string | undefined }> {
  if (listing.path === null) return [{ label: "Projects", path: undefined }];
  const parts = listing.path.split("/").filter(Boolean);
  const all = parts.map((part, index) => ({ label: part, path: `/${parts.slice(0, index + 1).join("/")}` }));
  if (!listing.restricted) return [{ label: "/", path: "/" }, ...all];
  // Above the project root is the project list, not the real parent folders.
  const depth = (listing.root ?? listing.path).split("/").filter(Boolean).length;
  return [{ label: "Projects", path: undefined }, ...all.slice(Math.max(0, depth - 1))];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A Finder-style folder picker for a remote connection: walk its folders,
 * make new ones, and pick the one the agent should work in.
 */
export function FolderBrowser({
  connectionLabel,
  list,
  make,
  onChoose,
  onClose,
}: {
  connectionLabel: string;
  list: (path?: string) => Promise<FolderListing>;
  make: (parent: string, name: string) => Promise<string>;
  onChoose: (path: string) => Promise<void>;
  onClose: () => void;
}) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<string | undefined>>([]);
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  // Row ids for aria-activedescendant: a path can hold spaces, which an id can't.
  const rowId = useId();
  const [typing, setTyping] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Escape is handled below, a step at a time; this keeps Tab inside and hands focus back.
  const listRef = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  // The last folder asked for, so a failed first load can be retried.
  const requested = useRef<string | undefined>(undefined);
  // When a crumb last navigated, so the double-click that follows doesn't open the path editor.
  const crumbClickAt = useRef(-Infinity);

  /** Show `path`; true once it is on screen, false if it failed or a newer load replaced it. */
  const load = useCallback(
    async (path: string | undefined, select?: string): Promise<boolean> => {
      const id = ++request.current;
      requested.current = path;
      setLoading(true);
      setError(null);
      try {
        const next = await list(path);
        if (id !== request.current) return false;
        setListing(next);
        setSelected(select ?? null);
        setFilter("");
        setNaming(null);
        // A folder opens at its top; Back and Up scroll to the folder they came from instead.
        if (select === undefined && listRef.current) listRef.current.scrollTop = 0;
        listRef.current?.focus();
        return true;
      } catch (cause) {
        if (id === request.current) setError(errorText(cause));
        return false;
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [list],
  );

  useEffect(() => {
    void load(undefined);
  }, [load]);

  const go = useCallback(
    (path: string | undefined, select?: string) => {
      const from = listing?.path ?? undefined;
      // Only a folder that actually opened goes into Back's history.
      void load(path, select).then((opened) => {
        if (opened && path !== from) setHistory((current) => [...current, from]);
      });
      listRef.current?.focus();
    },
    [listing, load],
  );

  const back = () => {
    if (history.length === 0 || loading) return;
    void load(history.at(-1), listing?.path ?? undefined).then((opened) => {
      if (opened) setHistory((current) => current.slice(0, -1));
    });
  };

  const canGoUp = listing !== null && listing.path !== null && (listing.parent !== null || listing.restricted);
  const up = () => {
    if (!canGoUp || listing.path === null || loading) return;
    go(listing.parent ?? undefined, listing.path);
  };

  const entries = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (listing?.entries ?? []).filter(
      (entry) =>
        (showHidden || !entry.name.startsWith(".") || listing?.path === null) &&
        (!needle || entry.name.toLowerCase().includes(needle)),
    );
  }, [filter, listing, showHidden]);

  // The selection only counts while its row is shown: a folder the filter or
  // the hidden-folder toggle took away is never what Open or Enter acts on.
  // `selected` itself is kept, so clearing the filter brings it back.
  const current = selected !== null && entries.some((entry) => entry.path === selected) ? selected : null;

  // Keep the keyboard cursor visible as it moves.
  useEffect(() => {
    if (selected === null) return;
    listRef.current
      ?.querySelector(`[data-path="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const selectedIndex = entries.findIndex((entry) => entry.path === current);
  const target = current ?? listing?.path ?? null;

  const choose = async (path: string | null) => {
    if (path === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onChoose(path);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  const createFolder = async () => {
    const name = naming?.trim();
    if (!name || listing?.path == null) {
      setNaming(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const path = await make(listing.path, name);
      await load(listing.path, path);
      listRef.current?.focus();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const onListKey = (event: React.KeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    // The rows on screen are the old folder's until the new one arrives: don't open them.
    if (loading && ["Enter", "ArrowRight", "ArrowLeft", "Backspace"].includes(event.key)) {
      event.preventDefault();
      return;
    }
    const index = entries.findIndex((entry) => entry.path === current);
    const move = (delta: number) => {
      const next = entries[Math.min(entries.length - 1, Math.max(0, index + delta))];
      if (next) setSelected(next.path);
    };
    if (event.key === "ArrowDown") move(index < 0 ? 0 : 1);
    else if (event.key === "ArrowUp") move(index < 0 ? entries.length : -1);
    else if (event.key === "Home") setSelected(entries[0]?.path ?? null);
    else if (event.key === "End") setSelected(entries.at(-1)?.path ?? null);
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey || current === null)) void choose(target);
    else if (event.key === "ArrowRight" || event.key === "Enter") {
      if (current !== null) go(current);
    } else if (event.key === "Backspace" && filter) setFilter((current) => current.slice(0, -1));
    else if (event.key === "ArrowLeft" || event.key === "Backspace") up();
    else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      // Typing filters, like Finder's type-to-select but narrower.
      setFilter((current) => current + event.key);
    } else return;
    event.preventDefault();
  };

  const listingPath = listing?.path ?? null;
  const name = (path: string | null) =>
    path === null ? "" : path === "/" ? "/" : (path.split("/").filter(Boolean).at(-1) ?? path);

  return (
    <Dialog
      aria-labelledby={`${rowId}-title`}
      onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            if (naming !== null) setNaming(null);
            else if (typing !== null) setTyping(null);
            else if (filter) setFilter("");
            else onClose();
          }
        }}
      className="folder-browser"
      onClose={onClose}
    >
      <DialogHeader id={`${rowId}-title`} icon={<Server size={16} />} onClose={onClose}>Choose a folder on {connectionLabel}</DialogHeader>

      <div className="folder-bar">
        <IconButton aria-label="Back" disabled={history.length === 0} onClick={back} title="Back">
          <ArrowLeft size={14} />
        </IconButton>
        <IconButton aria-label="Up" disabled={!canGoUp} onClick={up} title="Enclosing folder  ←">
          <ArrowUp size={14} />
        </IconButton>
        {listing?.home !== undefined && (
          <IconButton aria-label="Home" onClick={() => go(listing.home)} title="Home">
            <Home size={14} />
          </IconButton>
        )}
        {typing !== null ? (
          <TextField
            autoFocus
            aria-label="Folder path"
            className="folder-path-input"
            placeholder="/path/on/the/server"
            spellCheck={false}
            value={typing}
            onBlur={() => setTyping(null)}
            onChange={(event) => setTyping(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && typing.trim() && !event.nativeEvent.isComposing) {
                go(typing.trim().replace(/^~(?=\/|$)/, listing?.home ?? "~"));
                setTyping(null);
              }
            }}
          />
        ) : (
          <div
            className="folder-crumbs"
            onDoubleClick={(event) => {
              // A double-click on a parent crumb is just a hurried click, not a request to type. By now
              // the listing may have answered and made that crumb the current one, so go by the time.
              if ((event.target as Element).closest(".folder-crumb") && event.timeStamp - crumbClickAt.current < 1000) return;
              setTyping(listingPath ?? "");
            }}
          >
            {listing !== null &&
              crumbs(listing).map((crumb, index, all) => (
                <span className="folder-crumb-wrap" key={`${crumb.path ?? ""}-${index}`}>
                  {index > 0 && crumb.label !== "/" && all[index - 1]?.label !== "/" && (
                    <span className="folder-crumb-sep">/</span>
                  )}
                  <ItemButton
                    kind="inline"
                    aria-current={index === all.length - 1 ? "location" : undefined}
                    className="folder-crumb"
                    data-current={index === all.length - 1 ? "true" : "false"}
                    onClick={(event) => {
                      if (event.detail > 1 || index === all.length - 1) return;
                      crumbClickAt.current = event.timeStamp;
                      go(crumb.path);
                    }}
                  >
                    {crumb.label}
                  </ItemButton>
                </span>
              ))}
          </div>
        )}
        {/* Up here it stays in view however far the list is scrolled; the stale rows dim below. */}
        {loading && listing !== null && <Loader2 aria-label="Loading" className="spin folder-bar-spinner" size={14} />}
        <IconButton
          aria-label="Type a path"
          onClick={() => setTyping(listingPath ?? "")}
          title="Go to a path"
        >
          <Pencil size={14} />
        </IconButton>
      </div>

      <div className="folder-tools">
        <label className="folder-filter">
          <Search size={14} />
          <TextField
            inline
            aria-label="Filter folders"
            placeholder="Filter"
            spellCheck={false}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "Enter") {
                event.preventDefault();
                if (event.key === "Enter" && entries.length === 1 && entries[0]) go(entries[0].path);
                else {
                  setSelected(entries[0]?.path ?? null);
                  listRef.current?.focus();
                }
              }
            }}
          />
        </label>
        <IconButton
          aria-label={showHidden ? "Hide hidden folders" : "Show hidden folders"}
          aria-pressed={showHidden}
          onClick={() => setShowHidden((value) => !value)}
          title={showHidden ? "Hide hidden folders" : "Show hidden folders"}
        >
          {showHidden ? <Eye size={14} /> : <EyeOff size={14} />}
        </IconButton>
        <IconButton
          aria-label="New folder"
          disabled={listingPath === null}
          onClick={() => setNaming("")}
          title="New folder"
        >
          <FolderPlus size={14} />
        </IconButton>
      </div>

      <div
        aria-activedescendant={selectedIndex < 0 ? undefined : `${rowId}-${selectedIndex}`}
        aria-busy={loading}
        aria-label="Folders"
        className="folder-list"
        onKeyDown={onListKey}
        ref={listRef}
        role="listbox"
        tabIndex={0}
      >
        {naming !== null && (
          <div className="folder-row" data-selected="true">
            <Folder className="folder-icon" size={16} />
            <TextField
              inline
              autoFocus
              aria-label="New folder name"
              className="folder-name-input"
              disabled={busy}
              placeholder="New folder name"
              spellCheck={false}
              value={naming}
              onBlur={() => !naming.trim() && setNaming(null)}
              onChange={(event) => setNaming(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter" && !event.nativeEvent.isComposing) void createFolder();
                if (event.key === "Escape") setNaming(null);
              }}
            />
          </div>
        )}
        {entries.map((entry: FolderEntry, index) => (
          <ItemButton
            kind="row"
            aria-selected={entry.path === current}
            className="folder-row"
            data-path={entry.path}
            data-selected={entry.path === current ? "true" : "false"}
            id={`${rowId}-${index}`}
            key={entry.path}
            onClick={() => {
              setSelected(entry.path);
              listRef.current?.focus();
            }}
            // Keep focus on the list, or its arrow keys stop at the clicked row.
            onMouseDown={(event) => event.preventDefault()}
            onDoubleClick={() => !loading && go(entry.path)}
            role="option"
            tabIndex={-1}
            title={entry.path}
          >
            {entry.repo ? (
              <FolderGit2 className="folder-icon" size={16} />
            ) : (
              <Folder className="folder-icon" size={16} />
            )}
            <span className="folder-name">{entry.name}</span>
            {entry.repo && <span className="folder-badge">git</span>}
          </ItemButton>
        ))}
        {!loading && listing !== null && entries.length === 0 && naming === null && (
          <div className="folder-empty">
            {filter ? "No folders match." : listingPath === null ? "This server offers no projects." : "No folders inside."}
          </div>
        )}
        {!loading && listing === null && error !== null && (
          <div className="folder-failed" role="alert">
            <TriangleAlert size={16} />
            <span className="folder-failed-text">Couldn't load the folders on {connectionLabel}.</span>
            <span className="folder-failed-detail">{error}</span>
            <Button size="sm" onClick={() => void load(requested.current)}>
              <RotateCcw size={14} /> Try again
            </Button>
          </div>
        )}
        {listing?.truncated && <div className="folder-empty">Only the first 2,000 folders are shown.</div>}
        {loading && listing === null && (
          <div className="folder-loading">
            <Loader2 className="spin" size={14} />
          </div>
        )}
      </div>

      {error !== null && listing !== null && <div className="dialog-error folder-error">{error}</div>}
      <div className="dialog-actions folder-actions">
        {listing?.path === null && listing.restricted && current === null ? (
          <span className="dialog-hint">{connectionLabel} only lets agents work inside its projects.</span>
        ) : (
          <span className="dialog-hint folder-target" title={target ?? undefined}>
            {target}
          </span>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          disabled={target === null || busy}
          onClick={() => void choose(target)}
          title={`Open the selected folder  ${document.body.dataset["platform"] === "darwin" ? "⌘" : "Ctrl+"}Enter`}
        >
          {busy && naming === null ? <Loader2 className="spin" size={14} /> : null}
          {target === null ? "Open" : `Open “${name(target)}”`}
        </Button>
      </div>
    </Dialog>
  );
}
