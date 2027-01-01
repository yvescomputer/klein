// The side panel's frame: a strip of tabs where the inactive ones fold down
// to their icon (and what they're up to: a count, a spinner), the launcher
// behind "+", a second tab stacked under the front one, filling the window,
// and becoming a sheet over the chat when the window is narrow.
import { IconButton, ItemButton } from "./controls.js";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ArrowUpToLine,
  BookOpen,
  FolderTree,
  GitCompareArrows,
  Globe2,
  Layers,
  ListChecks,
  Maximize2,
  Minimize2,
  Monitor,
  Plus,
  SquareTerminal,
  Workflow,
  X,
} from "./icons/index.js";
import { ContextMenu, type MenuEntry } from "./menu.js";
import { modalOpen, useDismiss } from "./hooks.js";
import { FileGlyph, fileName } from "./panel-files.js";
import { activeSurface, stackedSurface, type PanelAction, type PanelState, type Surface, type SurfaceKind } from "./panel-surfaces.js";

/** What a tab is up to, shown on it even folded: a count, or work going on. */
export interface SurfaceStatus {
  changes?: number;
  running?: boolean;
  checklist?: { done: number; total: number };
  computerLive?: boolean;
  /** The run of agents its tab shows: what it is called, and whether it goes on. */
  workflow?: { label: string; running: boolean };
}

export const SURFACE_LABELS: Record<Exclude<SurfaceKind, "browser" | "file">, string> = {
  review: "Changes",
  run: "Terminal",
  checklist: "Checklist",
  workflow: "Workflow",
  computer: "Computer",
  document: "Document",
  files: "Files",
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export function surfaceLabel(surface: Surface, status?: SurfaceStatus): string {
  if (surface.kind === "workflow" && status?.workflow !== undefined) return status.workflow.label;
  if (surface.kind === "browser") return surface.title || hostOf(surface.url) || "New tab";
  if (surface.kind === "file") return fileName(surface.path);
  return SURFACE_LABELS[surface.kind];
}

export function SurfaceIcon({ surface, size = 14 }: { surface: Surface; size?: number }) {
  switch (surface.kind) {
    case "review":
      return <GitCompareArrows aria-hidden size={size} />;
    case "run":
      return <SquareTerminal aria-hidden size={size} />;
    case "checklist":
      return <ListChecks aria-hidden size={size} />;
    case "workflow":
      return <Workflow aria-hidden size={size} />;
    case "computer":
      return <Monitor aria-hidden size={size} />;
    case "document":
      return <BookOpen aria-hidden size={size} />;
    case "files":
      return <FolderTree aria-hidden size={size} />;
    case "browser":
      return <Globe2 aria-hidden size={size} />;
    case "file":
      return <FileGlyph path={surface.path} size={size} />;
  }
}

function StatusMark({ surface, status }: { surface: Surface; status: SurfaceStatus }) {
  if (surface.kind === "review" && status.changes !== undefined && status.changes > 0) {
    return <span className="panel-tab-count tabular-nums">{status.changes > 99 ? "99+" : status.changes}</span>;
  }
  if (surface.kind === "run" && status.running === true) return <span aria-label="running" className="panel-tab-pulse" />;
  if (surface.kind === "workflow" && status.workflow?.running === true) return <span aria-label="running" className="panel-tab-pulse" />;
  if (surface.kind === "computer" && status.computerLive === true) return <span aria-label="live" className="panel-tab-pulse" />;
  if (surface.kind === "checklist" && status.checklist !== undefined && status.checklist.total > 0) {
    const { done, total } = status.checklist;
    // A ring that fills as steps get done.
    const turn = Math.round((done / total) * 100);
    return (
      <span
        aria-label={`${done} of ${total} done`}
        className="panel-tab-ring"
        data-done={done === total ? "true" : undefined}
        style={{ ["--ring" as string]: `${turn}%` }}
      />
    );
  }
  return null;
}

export function PanelShell({
  panel,
  onPanel,
  status,
  launcher,
  render,
  available,
  resizer,
  sheet,
  onClose,
  onEscape,
  onSurfaceMenu,
}: {
  panel: PanelState;
  onPanel: (action: PanelAction) => void;
  status: SurfaceStatus;
  /** Builds the launcher with these choices, as a page or a popover. */
  launcher: (variant: "page" | "popover", done?: () => void) => ReactNode;
  /** A tab's content; `place` says where it shows. */
  render: (surface: Surface, place: "front" | "stacked") => ReactNode;
  /** Whether this chat can show the tab now; one it can't stays in the list but out of sight. */
  available: (surface: Surface) => boolean;
  resizer?: ReactNode;
  /** A narrow window: the panel lies over the chat. */
  sheet: boolean;
  onClose: () => void;
  /** Escape in the panel; returns whether it should close. */
  onEscape: (event: React.KeyboardEvent<HTMLElement>) => boolean;
  /** Extra items for a tab's right-click menu. */
  onSurfaceMenu: (surface: Surface) => MenuEntry[];
}) {
  const visible = panel.surfaces.filter(available);
  const front = activeSurface(panel);
  const shownFront = front !== undefined && available(front) ? front : undefined;
  const stackedRaw = stackedSurface(panel);
  const stacked = shownFront !== undefined && stackedRaw !== undefined && available(stackedRaw) ? stackedRaw : undefined;
  /** The launcher popover is open, at this spot (fixed, so the scrolling strip doesn't clip it). */
  const [adding, setAddingAt] = useState<{ top: number; left: number } | null>(null);
  const setAdding = (open: boolean | ((was: boolean) => boolean)) => {
    const next = typeof open === "function" ? open(adding !== null) : open;
    if (!next) return setAddingAt(null);
    const box = addRef.current?.getBoundingClientRect();
    if (box === undefined) return;
    setAddingAt({ top: box.bottom + 6, left: Math.max(8, Math.min(box.left, window.innerWidth - 360)) });
  };
  const [menu, setMenu] = useState<{ x: number; y: number; surface: Surface; keyboard: boolean } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [splitDrag, setSplitDrag] = useState<number | null>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const finishAdding = () => {
    setAddingAt(null);
    addRef.current?.querySelector("button")?.focus();
  };
  useDismiss(adding !== null, addRef, (how) => how === "key" ? finishAdding() : setAddingAt(null));

  // The tab in front scrolls into view in a crowded strip.
  useLayoutEffect(() => {
    stripRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [panel.active]);

  // ⌥⌘← / ⌥⌘→ step through the tabs, ⌥⌘W closes the one in front, from anywhere in the panel.
  const focusActive = () => {
    requestAnimationFrame(() => stripRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  const step = (by: number) => {
    if (visible.length === 0) return;
    const index = visible.findIndex((surface) => surface.id === shownFront?.id);
    const next = visible[(index + by + visible.length) % visible.length]!;
    onPanel({ type: "activate", id: next.id });
    focusActive();
  };

  const tabMenu = (surface: Surface): MenuEntry[] => {
    const entries: MenuEntry[] = [];
    if (surface.id === panel.stacked) {
      entries.push({ label: "Bring to front", onSelect: () => onPanel({ type: "activate", id: surface.id }) });
      entries.push({ label: "Unstack", onSelect: () => onPanel({ type: "stack", id: null }) });
    } else if (surface.id !== panel.active && shownFront !== undefined) {
      entries.push({
        label: `Stack under ${surfaceLabel(shownFront, status)}`,
        hint: "or ⌥-click the tab",
        onSelect: () => onPanel({ type: "stack", id: surface.id }),
      });
    } else if (surface.id === panel.active && visible.length > 1) {
      entries.push({ label: "Stack under the next tab", onSelect: () => onPanel({ type: "stack", id: surface.id }) });
    }
    if (surface.kind === "file" && surface.kept !== true) {
      entries.push({ label: "Keep open", onSelect: () => onPanel({ type: "keep", id: surface.id }) });
    }
    entries.push(...onSurfaceMenu(surface));
    const index = visible.findIndex((entry) => entry.id === surface.id);
    for (const direction of [-1, 1]) {
      const neighbour = visible[index + direction];
      if (!neighbour) continue;
      entries.push({
        label: direction < 0 ? "Move tab left" : "Move tab right",
        onSelect: () => onPanel({ type: "move", id: surface.id, to: panel.surfaces.indexOf(neighbour) }),
      });
    }
    entries.push({ label: "Close", divided: true, onSelect: () => onPanel({ type: "close-surface", id: surface.id }) });
    if (visible.length > 1) entries.push({ label: "Close others", onSelect: () => onPanel({ type: "close-others", id: surface.id }) });
    return entries;
  };

  const split = splitDrag ?? panel.split;

  return (
    <>
      {sheet && <div aria-hidden className="panel-scrim" onClick={onClose} />}
      <aside
        aria-label="Side panel"
        className="side-panel"
        data-maximized={panel.maximized ? "true" : undefined}
        data-sheet={sheet ? "true" : undefined}
        id="side-panel"
        onKeyDown={(event) => {
          if (event.altKey && (event.metaKey || event.ctrlKey) && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
            event.preventDefault();
            step(event.key === "ArrowRight" ? 1 : -1);
            return;
          }
          if (event.key !== "Escape" || event.defaultPrevented) return;
          if (adding !== null || modalOpen()) return;
          if (panel.maximized) {
            event.preventDefault();
            onPanel({ type: "maximize", on: false });
            return;
          }
          if (onEscape(event)) {
            event.preventDefault();
            onClose();
          }
        }}
      >
        {!panel.maximized && !sheet && resizer}
        <div className="side-head panel-head">
          <div
            aria-label="Panel tabs"
            className="panel-tabs"
            ref={stripRef}
            role={visible.length ? "tablist" : "group"}
            onDragOver={(event) => {
              if (dragging === null) return;
              event.preventDefault();
              const tabs = [...(stripRef.current?.querySelectorAll<HTMLElement>("[data-surface]") ?? [])];
              let at = tabs.length;
              for (let index = 0; index < tabs.length; index += 1) {
                const box = tabs[index]!.getBoundingClientRect();
                if (event.clientX < box.left + box.width / 2) {
                  at = index;
                  break;
                }
              }
              setDropAt(at);
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragging !== null && dropAt !== null) {
                // Indexes count the visible tabs; place it before the one it was dropped on.
                const before = visible[dropAt];
                const from = panel.surfaces.findIndex((surface) => surface.id === dragging);
                let to = before === undefined ? panel.surfaces.length : panel.surfaces.findIndex((surface) => surface.id === before.id);
                if (from < to) to -= 1;
                onPanel({ type: "move", id: dragging, to });
              }
              setDragging(null);
              setDropAt(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                if (event.altKey || event.metaKey || event.ctrlKey) return;
                event.preventDefault();
                step(event.key === "ArrowRight" ? 1 : -1);
              } else if ((event.key === "Home" || event.key === "End") && visible.length > 0) {
                event.preventDefault();
                onPanel({ type: "activate", id: visible[event.key === "Home" ? 0 : visible.length - 1]!.id });
                focusActive();
              } else if ((event.key === "Delete" || event.key === "Backspace") && shownFront !== undefined) {
                event.preventDefault();
                onPanel({ type: "close-surface", id: shownFront.id });
                focusActive();
              }
            }}
          >
            {visible.map((surface, index) => {
              const isFront = surface.id === shownFront?.id;
              const isStacked = surface.id === stacked?.id;
              const label = surfaceLabel(surface, status);
              return (
                <div
                  className="panel-tab"
                  data-drop-before={dropAt === index && dragging !== surface.id ? "true" : undefined}
                  data-dragging={dragging === surface.id ? "true" : undefined}
                  data-front={isFront ? "true" : undefined}
                  data-preview={surface.kind === "file" && surface.kept !== true ? "true" : undefined}
                  data-stacked={isStacked ? "true" : undefined}
                  data-surface={surface.id}
                  draggable
                  key={surface.id}
                  onDragEnd={() => {
                    setDragging(null);
                    setDropAt(null);
                  }}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", label);
                    setDragging(surface.id);
                  }}
                >
                  <ItemButton
                    kind="trigger"
                    aria-controls="panel-front"
                    aria-label={label}
                    aria-description={isStacked ? "Stacked below" : undefined}
                    aria-selected={isFront}
                    className="panel-tab-button"
                    role="tab"
                    tabIndex={isFront || (shownFront === undefined && index === 0) ? 0 : -1}
                    title={isFront ? label : `${label}  (⌥-click to stack)`}
                    onAuxClick={(event) => {
                      if (event.button !== 1) return;
                      event.preventDefault();
                      onPanel({ type: "close-surface", id: surface.id });
                    }}
                    onClick={(event) => {
                      if (event.altKey && !isFront) onPanel({ type: "stack", id: isStacked ? null : surface.id });
                      else onPanel({ type: "activate", id: surface.id });
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setMenu({ x: event.clientX, y: event.clientY, surface, keyboard: false });
                    }}
                    onDoubleClick={() => surface.kind === "file" && onPanel({ type: "keep", id: surface.id })}
                    onKeyDown={(event) => {
                      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                        event.preventDefault();
                        const box = event.currentTarget.getBoundingClientRect();
                        setMenu({ x: box.left, y: box.bottom + 4, surface, keyboard: true });
                      }
                    }}
                  >
                    <span className="panel-tab-icon">
                      <SurfaceIcon surface={surface} />
                      {isStacked && <Layers aria-hidden className="panel-tab-stack" size={12} />}
                    </span>
                    <span className="panel-tab-label">{label}</span>
                    <StatusMark status={status} surface={surface} />
                  </ItemButton>
                  <IconButton
                    size="xs"
                    aria-label={`Close ${label}`}
                    className="panel-tab-close"
                    tabIndex={-1}
                    title="Close"
                    onClick={() => onPanel({ type: "close-surface", id: surface.id })}
                  >
                    <X size={12} />
                  </IconButton>
                </div>
              );
            })}
            {dropAt === visible.length && dragging !== null && <span className="panel-drop-end" />}
          </div>
          <div className="panel-add" ref={addRef}>
            <IconButton
              aria-expanded={adding !== null}
              aria-haspopup="dialog"
              aria-label="Open in panel"
              data-on={adding !== null ? "true" : undefined}
              title="Open in panel"
              onClick={() => setAdding((value) => !value)}
            >
              <Plus size={14} />
            </IconButton>
            {adding !== null && (
              <div className="panel-add-popover" style={adding}>
                {launcher("popover", finishAdding)}
              </div>
            )}
          </div>
          <IconButton
            aria-label={panel.maximized ? "Restore panel" : "Fill the window"}
            aria-pressed={panel.maximized}
            className="panel-head-quiet"
            title={panel.maximized ? "Restore  (Esc)" : "Fill the window"}
            onClick={() => onPanel({ type: "maximize" })}
          >
            {panel.maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
          <IconButton aria-label="Close panel" onClick={onClose} title="Close panel">
            <X size={14} />
          </IconButton>
        </div>
        <div
          className="panel-body"
          data-stacked={stacked !== undefined ? "true" : undefined}
          ref={bodyRef}
          style={stacked !== undefined ? { gridTemplateRows: `minmax(0, ${split}fr) auto minmax(0, ${1 - split}fr)` } : undefined}
        >
          <div className="panel-slot" id="panel-front" role={shownFront === undefined ? "region" : "tabpanel"}
            aria-label={shownFront === undefined ? "Open in panel" : surfaceLabel(shownFront, status)}>
            {shownFront === undefined ? launcher("page") : render(shownFront, "front")}
          </div>
          {stacked !== undefined && (
            <>
              <div
                aria-label="Resize stacked tabs"
                aria-orientation="horizontal"
                aria-valuemax={80}
                aria-valuemin={20}
                aria-valuenow={Math.round(split * 100)}
                className="panel-divider"
                role="separator"
                tabIndex={0}
                onDoubleClick={() => onPanel({ type: "split", ratio: 0.55 })}
                onKeyDown={(event) => {
                  const ratio = event.key === "Home" ? 0.2 : event.key === "End" ? 0.8
                    : event.key === "ArrowUp" ? panel.split - 0.05 : event.key === "ArrowDown" ? panel.split + 0.05 : undefined;
                  if (ratio === undefined) return;
                  event.preventDefault();
                  onPanel({ type: "split", ratio });
                }}
                onPointerDown={(event) => {
                  const body = bodyRef.current;
                  if (body === null) return;
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  const box = body.getBoundingClientRect();
                  const ratioAt = (y: number) => Math.max(0.2, Math.min(0.8, (y - box.top) / box.height));
                  const move = (moveEvent: PointerEvent) => setSplitDrag(ratioAt(moveEvent.clientY));
                  const up = (upEvent: PointerEvent) => {
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", up);
                    setSplitDrag(null);
                    onPanel({ type: "split", ratio: ratioAt(upEvent.clientY) });
                  };
                  window.addEventListener("pointermove", move);
                  window.addEventListener("pointerup", up);
                }}
              >
                <span className="panel-divider-grip" />
              </div>
              <div className="panel-slot panel-slot-stacked" aria-label={surfaceLabel(stacked, status)} role="region">
                <div className="panel-stack-head">
                  <SurfaceIcon size={12} surface={stacked} />
                  <span className="panel-stack-label">{surfaceLabel(stacked, status)}</span>
                  <IconButton
                    aria-label="Bring to front"
                    title="Swap with the tab above"
                    onClick={() => onPanel({ type: "activate", id: stacked.id })}
                  >
                    <ArrowUpToLine size={12} />
                  </IconButton>
                  <IconButton
                    aria-label="Unstack"
                    title="Unstack"
                    onClick={() => onPanel({ type: "stack", id: null })}
                  >
                    <X size={12} />
                  </IconButton>
                </div>
                {render(stacked, "stacked")}
              </div>
            </>
          )}
        </div>
        {menu !== null && (
          <ContextMenu
            items={tabMenu(menu.surface)}
            keyboard={menu.keyboard}
            x={menu.x}
            y={menu.y}
            onClose={() => setMenu(null)}
          />
        )}
      </aside>
    </>
  );
}
