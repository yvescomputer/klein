// The side panel's launcher: one field that takes whatever you mean, a tab
// to open ("run", "files"), a web address, a file of the folder, or a command
// after ">", and the tabs it can open laid out under it. It is the empty
// panel's page, and the popover behind the tab strip's "+".
import { ItemButton, TextField } from "./controls.js";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Globe2, Search, SquareTerminal } from "./icons/index.js";
import type { DirTarget, FileMatch } from "../shared/ipc.js";
import { FileGlyph, fileName } from "./panel-files.js";

export interface LaunchOption {
  key: string;
  label: string;
  description: string;
  icon: ReactNode;
  /** Typed alone, this letter picks the option. */
  letter: string;
  available: boolean;
  /** Why it can't be opened, shown in place of the description. */
  reason?: string;
  /** Already open: picking it brings it to front. */
  open?: boolean;
  onSelect: () => void;
}

interface Result {
  id: string;
  icon: ReactNode;
  label: ReactNode;
  hint?: string;
  option?: LaunchOption;
  run: () => void;
}

/** Whether typed text reads as a web address rather than words. */
export function looksLikeAddress(text: string): boolean {
  const value = text.trim();
  if (value === "" || /\s/.test(value)) return false;
  if (/^https?:\/\//i.test(value)) return true;
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(value)) return true;
  return /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(value) && !/\.(tsx?|jsx?|md|json|css|py|rs|go|ya?ml|toml|lock|txt|sh)$/i.test(value);
}

export function PanelLauncher({
  variant,
  options,
  target,
  onBrowser,
  onFile,
  onRun,
  onDone,
}: {
  /** "page" fills the empty panel; "popover" hangs off the "+". */
  variant: "page" | "popover";
  options: LaunchOption[];
  /** The chat's folder, for file results; null when it has none here. */
  target: DirTarget | null;
  onBrowser: (address: string) => void;
  onFile: (path: string) => void;
  /** Null when the Terminal tab can't be used here. */
  onRun: ((command: string) => void) | null;
  /** A choice was made (or Escape): a popover closes. */
  onDone?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [files, setFiles] = useState<FileMatch[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const trimmed = query.trim();
  const listId = useId();

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Files that match, a beat after typing stops.
  useEffect(() => {
    if (target === null || trimmed.length < 2 || trimmed.startsWith(">") || looksLikeAddress(trimmed)) {
      setFiles([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      window.klein
        .listFiles(target, trimmed)
        .then((found) => live && setFiles(found.filter((match) => !match.directory).slice(0, 6)))
        .catch(() => live && setFiles([]));
    }, 90);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [target, trimmed]);

  const done = (run: () => void) => () => {
    run();
    onDone?.();
  };

  const results = useMemo<Result[]>(() => {
    if (trimmed === "") {
      return options.filter((option) => option.available).map((option) => ({
        id: `option:${option.key}`,
        icon: option.icon,
        label: option.label,
        option,
        run: done(option.onSelect),
      }));
    }
    const out: Result[] = [];
    const lower = trimmed.toLowerCase();
    if (trimmed.startsWith(">") || trimmed.startsWith("$ ")) {
      const command = trimmed.replace(/^(>|\$)\s*/, "");
      if (onRun !== null && command !== "") {
        out.push({
          id: "run",
          icon: <SquareTerminal size={14} />,
          label: (
            <>
              Run <code>{command}</code>
            </>
          ),
          hint: "in this chat's folder",
          run: done(() => onRun(command)),
        });
      }
      return out;
    }
    for (const option of options) {
      if (!option.available) continue;
      const label = option.label.toLowerCase();
      const matchesRun = option.key === "run" && "run".startsWith(lower);
      if (lower === option.letter.toLowerCase() || matchesRun || label.startsWith(lower) || (lower.length > 2 && label.includes(lower))) {
        out.push({
          id: `option:${option.key}`,
          icon: option.icon,
          label: option.label,
          ...(option.open ? { hint: "open" } : {}),
          run: done(option.onSelect),
        });
      }
    }
    if (looksLikeAddress(trimmed)) {
      out.push({
        id: "address",
        icon: <Globe2 size={14} />,
        label: (
          <>
            Open <span className="launcher-strong">{trimmed}</span>
          </>
        ),
        hint: "Browser",
        run: done(() => onBrowser(trimmed)),
      });
    }
    for (const match of files) {
      out.push({
        id: `file:${match.path}`,
        icon: <FileGlyph path={match.path} />,
        label: fileName(match.path),
        hint: match.path,
        run: done(() => onFile(match.path)),
      });
    }
    if (!looksLikeAddress(trimmed)) {
      out.push({
        id: "search",
        icon: <Search size={14} />,
        label: (
          <>
            Search the web for <span className="launcher-strong">“{trimmed}”</span>
          </>
        ),
        hint: "Browser",
        run: done(() => onBrowser(trimmed)),
      });
    }
    return out;
    // done closes over onDone, which a parent may make anew each render; the result list doesn't depend on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimmed, options, files, onRun, onBrowser, onFile]);

  const index = Math.min(cursor, Math.max(0, results.length - 1));
  useEffect(() => {
    listRef.current?.querySelector('[data-cursor="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [index, results.length]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (results.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setCursor((index + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      const result = results[index];
      if (result === undefined) return;
      event.preventDefault();
      result.run();
      setQuery("");
    } else if (event.key === "Escape") {
      if (query !== "") {
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
        setCursor(0);
      } else if (onDone !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        onDone();
      }
    }
  };

  return (
    <div className={`launcher launcher-${variant}`} {...(variant === "popover" ? { role: "dialog", "aria-label": "Open in panel" } : {})}>
      <label className="launcher-field">
        <Search aria-hidden size={14} />
        <TextField
          inline
          aria-label="Open a tab, a page, a file, or a command"
          role="combobox"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-activedescendant={results[index] !== undefined ? `${listId}-${index}` : undefined}
          placeholder="Open…"
          ref={inputRef}
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(0);
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="launcher-list" id={listId} ref={listRef} role="listbox" aria-label={trimmed !== "" ? "Matches" : "Tabs"}>
        {results.length === 0 ? (
          <div className="launcher-none" role="option" aria-disabled="true">Nothing matches.</div>
        ) : (
          results.map((result, position) => (
            <ItemButton
              kind="row"
              aria-selected={position === index}
              className="launcher-row"
              data-cursor={position === index ? "true" : undefined}
              data-open={result.option?.open ? "true" : undefined}
              id={`${listId}-${position}`}
              key={result.id}
              role="option"
              tabIndex={-1}
              title={result.option?.description}
              onMouseDown={(event) => event.preventDefault()}
              onClick={result.run}
              onMouseMove={() => setCursor(position)}
            >
              <span className="launcher-icon">{result.icon}</span>
              <span className="launcher-label">{result.label}</span>
              {result.hint !== undefined && <span className="launcher-hint">{result.hint}</span>}
              {result.option !== undefined && <kbd className="launcher-key">{result.option.letter}</kbd>}
            </ItemButton>
          ))
        )}
      </div>
      {variant === "page" && trimmed === "" && (
        <p className="launcher-tip">Type a web address, a file name, or &gt; and a command.</p>
      )}
    </div>
  );
}
