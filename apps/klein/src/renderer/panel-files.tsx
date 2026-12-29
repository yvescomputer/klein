// The side panel's Files tab (the chat folder's tree) and its file tabs (a
// file read-only, highlighted, with Markdown also readable as a page).
import { Button, IconButton, ItemButton, Segmented, TextField } from "./controls.js";
import { CopyButton } from "./copy-button.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import hljs from "highlight.js/lib/common";
import { ChevronRight, Code2, File, FileText, Folder, FolderOpen, Image as ImageIcon, RefreshCw, Search } from "./icons/index.js";
import type { DirTarget, PanelFile } from "../shared/ipc.js";
import { markdownBlocks, toggleCodeWrap } from "./markdown.js";

// ---- tree ----------------------------------------------------------------------------------

interface TreeNode {
  name: string;
  path: string;
  children?: Map<string, TreeNode>;
  sorted?: TreeNode[];
}

const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function buildTree(files: readonly string[]): TreeNode {
  const root: TreeNode = { name: "", path: "", children: new Map() };
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!;
    let node = root;
    let start = 0;
    while (true) {
      const slash = file.indexOf("/", start);
      const leaf = slash === -1;
      const name = leaf ? file.slice(start) : file.slice(start, slash);
      let child = node.children!.get(name);
      if (child === undefined) {
        child = { name, path: leaf ? file : file.slice(0, slash), ...(leaf ? {} : { children: new Map() }) };
        node.children!.set(name, child);
      } else if (!leaf && child.children === undefined) {
        child.children = new Map();
      }
      node = child;
      if (leaf) break;
      start = slash + 1;
    }
  }
  return root;
}

function sortedChildren(node: TreeNode): TreeNode[] {
  if (node.sorted !== undefined) return node.sorted;
  const list = [...(node.children?.values() ?? [])].sort((a, b) => {
    const folder = Number(b.children !== undefined) - Number(a.children !== undefined);
    return folder !== 0 ? folder : NAME_COLLATOR.compare(a.name, b.name);
  });
  node.sorted = list;
  return list;
}

interface FilterEntry {
  path: string;
  lower: string;
  lastSlash: number;
  mask: number;
}

function charBit(code: number): number {
  if (code >= 97 && code <= 122) return 1 << (code - 97);
  if (code >= 48 && code <= 57) return 1 << 26;
  if (code === 47) return 1 << 27;
  if (code === 46) return 1 << 28;
  if (code === 45 || code === 95) return 1 << 29;
  return 0;
}

function stringMask(lower: string): number {
  let mask = 0;
  for (let i = 0; i < lower.length; i += 1) mask |= charBit(lower.charCodeAt(i));
  return mask;
}

function prepareFilter(files: readonly string[]): FilterEntry[] {
  const out = new Array<FilterEntry>(files.length);
  for (let i = 0; i < files.length; i += 1) {
    const path = files[i]!;
    const lower = path.toLowerCase();
    out[i] = { path, lower, lastSlash: lower.lastIndexOf("/"), mask: stringMask(lower) };
  }
  return out;
}

function filterPrepared(entries: readonly FilterEntry[], query: string, limit = 200): string[] {
  const needle = query.trim().toLowerCase();
  if (needle === "" || limit <= 0) return [];
  const needleLen = needle.length;
  const needleMask = stringMask(needle);
  const top: Array<{ path: string; score: number }> = [];
  let worst = Infinity;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if ((entry.mask & needleMask) !== needleMask || entry.lower.length < needleLen) continue;
    const lower = entry.lower;
    const contains = lower.indexOf(needle);
    let tier: number;
    if (contains !== -1) {
      tier = contains >= entry.lastSlash ? 0 : 1;
    } else {
      let at = 0;
      for (let j = 0; j < needleLen; j += 1) {
        at = lower.indexOf(needle[j]!, at);
        if (at === -1) break;
        at += 1;
      }
      if (at === -1) continue;
      tier = 2;
    }
    const score = tier * 1000 + entry.path.length;
    if (top.length === limit && score >= worst) continue;
    let pos = top.length;
    while (pos > 0 && top[pos - 1]!.score > score) pos -= 1;
    top.splice(pos, 0, { path: entry.path, score });
    if (top.length > limit) top.pop();
    if (top.length === limit) worst = top[limit - 1]!.score;
  }
  return top.map((entry) => entry.path);
}

/** Paths that hold every letter of the query in order, best (shortest span in the name) first. */
export function filterPaths(files: readonly string[], query: string, limit = 200): string[] {
  const needle = query.trim().toLowerCase();
  if (needle === "" || limit <= 0) return [];
  return filterPrepared(prepareFilter(files), needle, limit);
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1) || path;
}

export function FileGlyph({ path, size = 14 }: { path: string; size?: number }) {
  const ext = extension(path);
  if (IMAGE_EXTENSIONS.has(ext)) return <ImageIcon aria-hidden size={size} />;
  if (ext === "md" || ext === "txt" || ext === "mdx") return <FileText aria-hidden size={size} />;
  return <File aria-hidden size={size} />;
}

interface VisibleRow {
  node: TreeNode;
  level: number;
  position: number;
  siblings: number;
}

function visibleRows(root: TreeNode, expanded: ReadonlySet<string>): VisibleRow[] {
  const rows: VisibleRow[] = [];
  function visit(parent: TreeNode, level: number) {
    const children = sortedChildren(parent);
    children.forEach((node, index) => {
      rows.push({ node, level, position: index + 1, siblings: children.length });
      if (node.children && expanded.has(node.path)) visit(node, level + 1);
    });
  }
  visit(root, 1);
  return rows;
}

/** Must match `.files-row { height: 24px }` in panel.css. */
const TREE_ROW_HEIGHT = 24;
const TREE_OVERSCAN = 15;
/** Render small trees directly; virtualize once an expanded tree grows past this. */
const VIRTUAL_THRESHOLD = 200;

export function FilesSurface({
  target,
  refreshKey,
  selected,
  onOpen,
}: {
  target: DirTarget;
  refreshKey: number;
  /** The file in front, marked in the tree. */
  selected: string | null;
  onOpen: (path: string, keep: boolean) => void;
}) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [reload, setReload] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [treeFocus, setTreeFocus] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const pendingFocus = useRef<number | null>(null);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    window.klein
      .listAllFiles(target)
      .then((list) => {
        if (!live) return;
        setFiles(list.files);
        setTruncated(list.truncated);
        setError(null);
      })
      .catch((reason: unknown) => live && setError(reason instanceof Error ? reason.message : String(reason)));
    return () => {
      live = false;
    };
  }, [target, refreshKey, reload]);

  // The file in front shows in the tree: its folders open.
  useEffect(() => {
    if (selected === null) return;
    const parts = selected.split("/");
    if (parts.length < 2) return;
    setExpanded((current) => {
      const next = new Set(current);
      for (let index = 1; index < parts.length; index += 1) next.add(parts.slice(0, index).join("/"));
      return next.size === current.size ? current : next;
    });
  }, [selected]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const measure = () => setViewportHeight(list.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const tree = useMemo(() => (files === null ? null : buildTree(files)), [files]);
  const filterEntries = useMemo(() => (files === null ? null : prepareFilter(files)), [files]);
  const rows = useMemo(() => tree === null ? [] : visibleRows(tree, expanded), [tree, expanded]);
  const matches = useMemo(() => (filterEntries === null ? [] : filterPrepared(filterEntries, query)), [filterEntries, query]);
  const toggle = useCallback(
    (path: string) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    [],
  );

  const filtering = query.trim() !== "";
  const activeMatch = Math.min(cursor, Math.max(0, matches.length - 1));
  const virtual = !filtering && rows.length > VIRTUAL_THRESHOLD;
  const viewStart = virtual ? Math.max(0, Math.floor(scrollTop / TREE_ROW_HEIGHT) - TREE_OVERSCAN) : 0;
  const viewEnd = virtual
    ? Math.min(rows.length, Math.ceil((scrollTop + (viewportHeight || 600)) / TREE_ROW_HEIGHT) + TREE_OVERSCAN)
    : rows.length;
  const renderedRows = virtual ? rows.slice(viewStart, viewEnd) : rows;
  const tabStop = renderedRows.some(({ node }) => node.path === treeFocus) ? treeFocus : renderedRows[0]?.node.path;
  const empty = error !== null || tree === null || (filtering ? matches : rows).length === 0;

  useLayoutEffect(() => {
    const targetIndex = pendingFocus.current;
    if (targetIndex === null) return;
    const element = listRef.current?.querySelector<HTMLElement>(`[data-index="${targetIndex}"]`);
    if (element) {
      pendingFocus.current = null;
      element.focus();
    }
  }, [viewStart, viewEnd, rows]);

  useEffect(() => {
    if (filtering) listRef.current?.querySelector('[data-cursor="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [filtering, activeMatch, matches]);

  const treeKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = Number((event.target as HTMLElement).dataset.index);
    const row = rows[index];
    if (!row || event.metaKey || event.ctrlKey || event.altKey) return;
    const { node, level } = row;
    let next = index;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = rows.length - 1; break;
      case "ArrowDown": next += 1; break;
      case "ArrowUp": next -= 1; break;
      case "ArrowRight":
        if (node.children) {
          if (expanded.has(node.path)) next += 1;
          else toggle(node.path);
        }
        break;
      case "ArrowLeft":
        if (node.children && expanded.has(node.path)) toggle(node.path);
        else if (level > 1) {
          while (next > 0 && rows[next]!.level >= level) next -= 1;
        }
        break;
      default: return;
    }
    event.preventDefault();
    if (next !== index && next >= 0 && next < rows.length) {
      const element = listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`);
      if (element) {
        element.focus();
      } else if (listRef.current !== null) {
        pendingFocus.current = next;
        const nextTop = Math.max(0, next * TREE_ROW_HEIGHT - (viewportHeight || 600) / 2);
        listRef.current.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    }
  };

  return (
    <div className="files-surface">
      <div className="files-search">
        <Search aria-hidden size={14} />
        <TextField
          inline
          aria-label="Filter files"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={filtering && !empty}
          aria-controls={filtering && !empty ? listId : undefined}
          aria-activedescendant={filtering && !empty ? `${listId}-${activeMatch}` : undefined}
          placeholder={files === null ? "Listing files…" : `Filter ${files.length.toLocaleString()} files`}
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || query === "" || error !== null) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setCursor(Math.max(0, Math.min(matches.length - 1, activeMatch + step)));
            } else if (event.key === "Enter" && matches[activeMatch] !== undefined) {
              event.preventDefault();
              onOpen(matches[activeMatch]!, event.metaKey || event.ctrlKey);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
          }}
        />
        <IconButton size="sm" aria-label="Refresh" onClick={() => setReload((value) => value + 1)} title="Refresh">
          <RefreshCw size={12} />
        </IconButton>
      </div>
      <div
        className="files-list"
        id={listId}
        ref={listRef}
        role={empty ? "group" : filtering ? "listbox" : "tree"}
        aria-label={filtering ? "Matching files" : "Files"}
        onKeyDown={filtering ? undefined : treeKeys}
        onScroll={virtual ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
      >
        {error !== null ? (
          <div className="side-empty" role="alert">{error}</div>
        ) : tree === null ? (
          <div className="side-empty" role="status">Listing files…</div>
        ) : empty ? (
          <div className="side-empty" role="status">{filtering ? `No file matches “${query}”.` : "No files in this folder."}</div>
        ) : filtering ? (
          matches.map((path, index) => (
            <ItemButton
              kind="row"
              aria-selected={index === activeMatch}
              className="files-row files-match"
              data-cursor={index === activeMatch ? "true" : undefined}
              data-selected={selected === path ? "true" : undefined}
              id={`${listId}-${index}`}
              key={path}
              role="option"
              tabIndex={-1}
              title={path}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onOpen(path, false)}
              onDoubleClick={() => onOpen(path, true)}
              onMouseMove={() => setCursor(index)}
            >
              <FileGlyph path={path} />
              <span className="files-name">{fileName(path)}</span>
              <span className="files-dir">{path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""}</span>
            </ItemButton>
          ))
        ) : (
          <>
            {viewStart > 0 && <div aria-hidden style={{ height: viewStart * TREE_ROW_HEIGHT }} />}
            {renderedRows.map(({ node, level, position, siblings }, offset) => {
              const index = viewStart + offset;
              const folder = node.children !== undefined;
              const open = folder && expanded.has(node.path);
              return (
                <ItemButton
                  kind="row"
                  aria-expanded={folder ? open : undefined}
                  aria-level={level}
                  aria-posinset={position}
                  aria-setsize={siblings}
                  aria-selected={folder ? undefined : selected === node.path}
                  className="files-row"
                  data-index={index}
                  data-selected={selected === node.path ? "true" : undefined}
                  key={node.path}
                  role="treeitem"
                  style={{ paddingLeft: `calc(var(--panel-x) + ${(level - 1) * 12}px)` }}
                  tabIndex={node.path === tabStop ? 0 : -1}
                  title={node.path}
                  onFocus={() => setTreeFocus(node.path)}
                  onClick={() => (folder ? toggle(node.path) : onOpen(node.path, false))}
                  onDoubleClick={() => !folder && onOpen(node.path, true)}
                >
                  {folder ? (
                    <>
                      <ChevronRight aria-hidden className="files-chevron" data-open={open ? "true" : undefined} size={12} />
                      {open ? <FolderOpen aria-hidden size={14} /> : <Folder aria-hidden size={14} />}
                    </>
                  ) : (
                    <>
                      <span className="files-chevron-space" />
                      <FileGlyph path={node.path} />
                    </>
                  )}
                  <span className="files-name">{node.name}</span>
                </ItemButton>
              );
            })}
            {viewEnd < rows.length && <div aria-hidden style={{ height: (rows.length - viewEnd) * TREE_ROW_HEIGHT }} />}
          </>
        )}
      </div>
      {truncated && !filtering && <div className="files-note" role="status">Only the first {files?.length.toLocaleString()} files are listed.</div>}
    </div>
  );
}

// ---- one file ------------------------------------------------------------------------------

const LANGUAGE_ALIASES: Record<string, string> = {
  tsx: "typescript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  yml: "yaml",
  h: "c",
  hpp: "cpp",
  rs: "rust",
  py: "python",
  rb: "ruby",
  sh: "bash",
  zsh: "bash",
  md: "markdown",
  mdx: "markdown",
  kt: "kotlin",
  toml: "ini",
  html: "xml",
  svg: "xml",
};

/** Highlighting past this much text costs more than it gives. */
const MAX_HIGHLIGHT_CHARS = 200_000;
/** Lines drawn before "Show all". */
const FIRST_LINES = 4_000;

function highlighted(text: string, path: string): string | null {
  if (text.length > MAX_HIGHLIGHT_CHARS) return null;
  const ext = extension(path);
  const language = LANGUAGE_ALIASES[ext] ?? ext;
  if (language === "" || hljs.getLanguage(language) === undefined) return null;
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function FileSurface({
  target,
  path,
  refreshKey,
  onOpenInEditor,
  onOpenLink,
  onKeep,
}: {
  target: DirTarget;
  path: string;
  refreshKey: number;
  onOpenInEditor: (path: string) => void;
  /** A web link in a Markdown page: it opens in a Browser tab. */
  onOpenLink: (url: string) => void;
  /** Scrolling or selecting in a file only looked at keeps its tab. */
  onKeep: () => void;
}) {
  const [file, setFile] = useState<PanelFile | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const ext = extension(path);
  const markdown = ext === "md" || ext === "mdx";
  const [page, setPage] = useState(markdown);
  const kept = useRef(false);

  useEffect(() => {
    let live = true;
    let url: string | null = null;
    setError(null);
    if (IMAGE_EXTENSIONS.has(ext)) {
      window.klein
        .readToolImage(target, path)
        .then((read) => {
          if (!live) return;
          if (read === null) {
            setError("This image can't be shown here.");
            return;
          }
          url = URL.createObjectURL(new Blob([read.bytes as BlobPart], { type: read.mime }));
          setImage(url);
        })
        .catch((reason: unknown) => live && setError(reason instanceof Error ? reason.message : String(reason)));
    } else {
      window.klein
        .readPanelFile(target, path)
        .then((read) => live && setFile(read))
        .catch((reason: unknown) => live && setError(reason instanceof Error ? reason.message : String(reason)));
    }
    return () => {
      live = false;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [target, path, ext, refreshKey]);

  const text = file?.text ?? "";
  const lines = useMemo(() => text.split("\n"), [text]);
  const shownText = all || lines.length <= FIRST_LINES ? text : lines.slice(0, FIRST_LINES).join("\n");
  const html = useMemo(() => (file === null || file.binary ? null : highlighted(shownText, path)), [file, shownText, path]);
  const pageHtml = useMemo(() => (markdown && page && file !== null ? markdownBlocks(text, false).join("") : null), [markdown, page, file, text]);
  const lineCount = Math.min(lines.length, all ? lines.length : FIRST_LINES);
  const keep = () => {
    if (kept.current) return;
    kept.current = true;
    onKeep();
  };

  return (
    <div className="file-surface">
      <div className="file-bar">
        <span className="file-path" title={path}>
          {path.includes("/") && <span className="file-dir">{path.slice(0, path.lastIndexOf("/") + 1)}</span>}
          <span className="file-base">{fileName(path)}</span>
        </span>
        {file !== null && <span className="file-size tabular-nums">{sizeLabel(file.size)}</span>}
        {markdown && file !== null && (
          <Segmented
            aria-label="Markdown view"
            className="file-mode"
            value={page ? "page" : "source"}
            options={[{ value: "page", label: "Page" }, { value: "source", label: "Source" }]}
            onChange={(mode) => setPage(mode === "page")}
          />
        )}
        <CopyButton size="sm" label="Copy path" text={path} />
        <IconButton size="sm" aria-label="Open in editor" onClick={() => onOpenInEditor(path)} title="Open in editor">
          <Code2 size={14} />
        </IconButton>
      </div>
      <div className="file-body" tabIndex={0} aria-label={path} role="region" onScroll={keep} onMouseUp={() => window.getSelection()?.toString() && keep()}>
        {error !== null ? (
          <div className="side-empty" role="alert">{error}</div>
        ) : image !== null ? (
          <div className="file-image">
            <img alt={fileName(path)} src={image} />
          </div>
        ) : file === null ? (
          <div className="side-empty" role="status">Loading file…</div>
        ) : file.binary ? (
          <div className="side-empty">
            {fileName(path)} isn't text ({sizeLabel(file.size)}).{" "}
            <Button size="sm" variant="link" onClick={() => onOpenInEditor(path)}>
              Open it in your editor
            </Button>
          </div>
        ) : pageHtml !== null ? (
          <div
            className="file-page markdown"
            dangerouslySetInnerHTML={{ __html: pageHtml }}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              if (toggleCodeWrap(target)) return;
              const anchor = target.closest("a");
              if (anchor === null) return;
              event.preventDefault();
              const href = anchor.getAttribute("href") ?? "";
              if (/^https?:\/\//i.test(href)) onOpenLink(href);
            }}
          />
        ) : (
          <div className="file-code">
            <div aria-hidden className="file-gutter tabular-nums">
              {Array.from({ length: lineCount }, (_, index) => (
                <span key={index}>{index + 1}</span>
              ))}
            </div>
            {html !== null ? (
              <pre className="file-text hljs">
                <code dangerouslySetInnerHTML={{ __html: html }} />
              </pre>
            ) : (
              <pre className="file-text">
                <code>{shownText}</code>
              </pre>
            )}
          </div>
        )}
        {file !== null && !file.binary && !page && lines.length > FIRST_LINES && !all && (
          <Button size="sm" variant="link" className="file-more" onClick={() => setAll(true)}>
            Show all {lines.length.toLocaleString()} lines
          </Button>
        )}
        {file?.truncated === true && (
          <div className="files-note">Only the first {sizeLabel(file.text.length)} of this file is shown.</div>
        )}
      </div>
    </div>
  );
}
