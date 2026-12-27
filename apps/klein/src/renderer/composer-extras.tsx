import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Box,
  CornerDownRight,
  Eraser,
  File,
  Folder,
  Gauge,
  GitCommitHorizontal,
  GitFork,
  Hand,
  MessagesSquare,
  Pencil,
  RotateCcw,
  Settings,
  Sparkles,
  SquarePen,
  Terminal,
  Workflow,
  X,
  Zap,
} from "./icons/index.js";
import type { KleinIcon } from "./icons/index.js";
import type { RateLimit, ReasoningEffort, Usage } from "@klein-kit/core";
import { Button, IconButton, ItemButton, TextArea } from "./controls.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import type { Attachment, CustomCommand, FileMatch } from "../shared/ipc.js";
import { referenceText } from "../shared/references.js";
export { activeToken, expandCommand, findCustomCommand, mentionFor } from "../shared/composer-tokens.js";
import { inHiddenPane } from "./parked-pane.js";
import { formatAge, type QueuedPrompt } from "./state.js";
import type { ThreadOption } from "./thread-mentions.js";
import type { MachineOption, ModelMention } from "./mention-catalog.js";
import { MentionIcon } from "./mention-chip.js";
import { Facts } from "./facts.js";
import { DockSection } from "./ui/composer.js";

/** Gap kept between a composer menu and the pane's edge. */
const MENU_MARGIN = 12;

export interface MenuPlacement {
  side: "above" | "below";
  style: { maxHeight: number; maxWidth: number } & ({ left: number } | { right: number });
}

/**
 * Where a composer menu opens: on its usual side when it fits there, else on
 * whichever side has more room, and never taller than that room. A new chat's
 * composer sits mid-page in a scroller that would clip it.
 */
export function useMenuPlacement(
  open: boolean,
  wrapRef: React.RefObject<HTMLElement | null>,
  menuRef: React.RefObject<HTMLElement | null>,
  align: "start" | "end" = "start",
): MenuPlacement | undefined {
  const [placement, setPlacement] = useState<MenuPlacement | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open || !wrapRef.current || !menuRef.current) {
      setPlacement(undefined);
      return undefined;
    }
    const measure = () => {
      const wrap = wrapRef.current;
      const menu = menuRef.current;
      if (!wrap || !menu || inHiddenPane(wrap)) return;
      const box = wrap.getBoundingClientRect();
      const pane = wrap.closest(".panes, .workspace-scroll")?.getBoundingClientRect();
      const above = box.top - (pane?.top ?? 0) - MENU_MARGIN;
      const below = (pane?.bottom ?? window.innerHeight) - box.bottom - MENU_MARGIN;
      const required = menu.scrollHeight + 6;
      const side = above >= required || above >= below ? "above" : "below";
      const min = (pane?.left ?? 0) + MENU_MARGIN;
      const max = (pane?.right ?? window.innerWidth) - MENU_MARGIN;
      const maxWidth = Math.max(0, max - min);
      const width = Math.min(menu.offsetWidth, maxWidth);
      const anchor = align === "end" ? box.right - width : box.left;
      const left = Math.max(min, Math.min(anchor, max - width));
      const offset = align === "end" ? { left: "auto", right: box.right - (left + width) } : { left: left - box.left };
      const maxHeight = Math.max(0, Math.floor(side === "above" ? above : below) - 8);
      setPlacement({ side, style: { maxHeight, maxWidth, ...offset } });
    };
    measure();
    // The permission menu shields custom UI as it opens: once App has taken
    // custom banners and widgets away too, the pane may have moved. Measure again.
    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(wrapRef.current);
    observer.observe(menuRef.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      cancelAnimationFrame(frame);
    };
  }, [open, align, wrapRef, menuRef]);
  return placement;
}

/** Opens the model picker of the chat in front: its shortcut, `/model`, the palette. */
export const CHOOSE_MODEL_EVENT = "klein:choose-model";

export function useChooseModel(wrapRef: React.RefObject<HTMLElement | null>, disabled: boolean, open: () => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (disabled) return undefined;
    // Panes out of sight stay mounted, and of two side by side one has the focus.
    const show = () => {
      const pane = wrapRef.current?.closest<HTMLElement>(".chat, .start");
      if (pane == null || pane.matches('[data-active="true"]')) latest.current();
    };
    window.addEventListener(CHOOSE_MODEL_EVENT, show);
    return () => window.removeEventListener(CHOOSE_MODEL_EVENT, show);
  }, [wrapRef, disabled]);
}

// ---- reasoning effort ----------------------------------------------------------------------

const EFFORT_LABELS: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
};

/** Every level any agent reports, lowest first. */
export const EFFORT_LEVELS = Object.keys(EFFORT_LABELS) as ReasoningEffort[];

export function effortLabel(effort: string): string {
  return EFFORT_LABELS[effort] ?? effort[0]!.toUpperCase() + effort.slice(1);
}

// ---- usage ----------------------------------------------------------------------------------

/**
 * Token counts the short way: 1.5k, 120k, 1M. A value that rounds up to the
 * next unit rolls over (999,600 is 1M, not 1000k), and ".0" is dropped.
 */
export function compact(value: number): string {
  const trim = (scaled: number, digits: number) => String(Number(scaled.toFixed(digits)));
  if (value < 1_000) return String(value);
  if (value < 999_500) return `${trim(value / 1_000, value < 9_950 ? 1 : 0)}k`;
  return `${trim(value / 1_000_000, 1)}M`;
}

export function resetLabel(limit: RateLimit): string | undefined {
  if (limit.resetsAt === undefined) return undefined;
  // Providers report seconds or milliseconds since the epoch.
  const at = limit.resetsAt < 1e12 ? limit.resetsAt * 1000 : limit.resetsAt;
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 0) return undefined;
  if (minutes < 60) return `resets in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `resets in ${hours}h` : `resets in ${Math.round(hours / 24)}d`;
}

/** Claude reports its windows by name; two weekly ones can show at once. */
const WINDOW_NAMES: Record<string, string> = {
  five_hour: "5-hour limit",
  seven_day: "Weekly limit",
  seven_day_opus: "Weekly limit (Opus)",
  seven_day_sonnet: "Weekly limit (Sonnet)",
  // The per-model bucket; "(included models)" would wrap the popover row.
  seven_day_overage_included: "Weekly limit (included)",
  overage: "Extra usage",
};

export function windowName(limit: RateLimit): string {
  const named = WINDOW_NAMES[limit.name];
  if (named !== undefined) return named;
  if (limit.windowMinutes !== undefined) {
    if (limit.windowMinutes % 1440 === 0) return `${limit.windowMinutes / 1440}-day limit`;
    if (limit.windowMinutes % 60 === 0) return `${limit.windowMinutes / 60}-hour limit`;
    return `${limit.windowMinutes}-minute limit`;
  }
  return `${limit.name[0]?.toUpperCase() ?? ""}${limit.name.slice(1)} limit`;
}

/** How close a share is to its limit, on the scale the ring and the bars both use. */
export function usageLevel(fraction: number): "low" | "mid" | "high" {
  return fraction > 0.9 ? "high" : fraction > 0.7 ? "mid" : "low";
}

/** What a chat has used, as rows to read. */
export function usageRows(usage: Usage | undefined): [string, string][] {
  const used = usage?.contextUsed;
  const capacity = usage?.contextWindow;
  const rows: [string, string][] = [];
  if (used !== undefined) {
    rows.push(["Context", capacity !== undefined ? `${used.toLocaleString()} / ${capacity.toLocaleString()}` : used.toLocaleString()]);
  }
  if (usage?.inputTokens !== undefined) rows.push(["Input tokens", usage.inputTokens.toLocaleString()]);
  if (usage?.cachedInputTokens !== undefined) rows.push(["Cached input", usage.cachedInputTokens.toLocaleString()]);
  if (usage?.outputTokens !== undefined) rows.push(["Output tokens", usage.outputTokens.toLocaleString()]);
  if (usage?.reasoningTokens !== undefined) rows.push(["Reasoning tokens", usage.reasoningTokens.toLocaleString()]);
  if (usage?.costUSD !== undefined) rows.push(["Cost", `$${usage.costUSD.toFixed(usage.costUSD < 1 ? 3 : 2)}`]);
  return rows;
}

// ---- queue ----------------------------------------------------------------------------------

/** Files drawn beside a queued message before the rest are only named. */
const QUEUED_FILES = 4;

/** What goes with a queued message, small, at the end of its line. */
function QueuedFiles({ files }: { files: readonly Attachment[] }) {
  const rest = files.slice(QUEUED_FILES);
  return (
    <span className="queue-files" role="group" aria-label={`Attached: ${files.map((file) => file.name).join(", ")}`}>
      {files.slice(0, QUEUED_FILES).map((file) => (
        <span className="queue-file" key={file.id} title={file.name}>
          {file.kind === "image" && file.previewUrl !== "" ? <img alt="" src={file.previewUrl} /> : <File size={12} />}
        </span>
      ))}
      {rest.length > 0 && <span className="queue-files-more" title={rest.map((file) => file.name).join("\n")}>…</span>}
    </span>
  );
}

/** A queued message being edited in its row. */
interface QueueEdit {
  /** As it was when the edit began. */
  entry: QueuedPrompt;
  text: string;
  saving?: boolean;
  /** Why saving it failed. The words stay here to try again. */
  error?: string;
}

/** The message in its row with its words open, like a sent message being edited. */
function QueueEditor({ edit, onChange, onSave, onCancel }: {
  edit: QueueEdit;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const hint = useId();
  const saving = edit.saving === true;
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const end = field.current?.value.length ?? 0;
    field.current?.focus();
    field.current?.setSelectionRange(end, end);
  }, []);
  return (
    <form className="message-editor" aria-busy={saving} onSubmit={(event) => {
      event.preventDefault();
      onSave();
    }}>
      <TextArea
        inline
        ref={field}
        aria-label="Edit queued message"
        aria-describedby={hint}
        value={edit.text}
        readOnly={saving}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!event.repeat) onSave();
          }
        }}
      />
      <div>
        {edit.entry.attachments.length > 0 && <QueuedFiles files={edit.entry.attachments} />}
        <small id={hint} role={edit.error !== undefined ? "alert" : undefined}>
          {edit.error !== undefined ? `Couldn't save: ${edit.error}` : "It waits while you edit."}
        </small>
        <Button disabled={saving} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving || !canSave(edit)}>Save</Button>
      </div>
    </form>
  );
}

/** Files or quotes alone are a message too, if that is what it was. */
function canSave({ entry, text }: QueueEdit): boolean {
  return text.trim() !== "" || entry.text.trim() === "";
}

interface QueueListProps {
  queue: readonly QueuedPrompt[];
  /** A turn is running, which a message can be sent into. */
  running?: boolean;
  /** The agent the messages wait for while it starts: they were just sent and show nowhere else, so the list opens. */
  waitingFor?: string | undefined;
  /** How the agent takes a steered prompt: mid-turn, or by stopping the turn for it. */
  steering?: "native" | "emulated";
  onCancel: (turnId: string) => void;
  /** Keeps the prompt from starting while it is edited, or lets it go. False when it can't be edited here. */
  onHold?: (turnId: string, held: boolean) => Promise<boolean>;
  /** Gives the prompt new words at its place. False when it had left the queue. */
  onEdit?: (entry: QueuedPrompt, text: string) => Promise<boolean>;
  /** The prompt left the queue before its new words were saved. */
  onEditMissed?: (entry: QueuedPrompt, text: string) => void;
  /** An edit was saved or dropped, and its row is a row again. `rejoin`: it was on its way into the running turn, and nothing stopped that. */
  onEditDone?: (entry: QueuedPrompt, rejoin: boolean) => void;
  /** Sends the prompt now, into the running turn if there is one. */
  onSteer?: (turnId: string) => void;
}

/** What is up next, and apart from it what a Stop left waiting for the user. */
export function QueueList({
  queue,
  running,
  waitingFor,
  steering,
  onCancel,
  onHold,
  onEdit,
  onEditMissed,
  onEditDone,
  onSteer,
}: QueueListProps) {
  const [edits, setEdits] = useState<Readonly<Record<string, QueueEdit>>>({});
  const patch = (turnId: string, change: Partial<QueueEdit>) =>
    setEdits((current) => (current[turnId] === undefined ? current : { ...current, [turnId]: { ...current[turnId], ...change } }));
  const close = (turnId: string) => setEdits(({ [turnId]: _closed, ...rest }) => rest);

  const begin = async (entry: QueuedPrompt) => {
    if (!(await onHold?.(entry.turnId, true))) return;
    if (gone.current) void onHold?.(entry.turnId, false);
    else setEdits((current) => ({ ...current, [entry.turnId]: current[entry.turnId] ?? { entry, text: entry.text } }));
  };
  const done = (entry: QueuedPrompt) =>
    onEditDone?.(entry, entry.joining === true && latest.current.queue.some((now) => now.turnId === entry.turnId && !now.held));
  const cancel = (entry: QueuedPrompt) => {
    close(entry.turnId);
    void onHold?.(entry.turnId, false);
    done(entry);
  };
  const save = async (edit: QueueEdit) => {
    const { entry: { turnId }, saving } = edit;
    if (saving || !canSave(edit) || onEdit === undefined) return;
    if (edit.text.trim() === edit.entry.text.trim()) return cancel(edit.entry);
    patch(turnId, { saving: true });
    try {
      const saved = await onEdit(edit.entry, edit.text.trim());
      close(turnId);
      if (saved) done(edit.entry);
      else onEditMissed?.(edit.entry, edit.text);
    } catch (error) {
      patch(turnId, { saving: false, error: error instanceof Error ? error.message : String(error) });
    }
  };

  // Held or not, a message can go while it's edited: sent from another device,
  // or its server let go of it when the connection dropped.
  useEffect(() => {
    for (const edit of Object.values(edits)) {
      if (edit.saving || queue.some((entry) => entry.turnId === edit.entry.turnId)) continue;
      close(edit.entry.turnId);
      if (edit.text.trim() !== edit.entry.text.trim()) onEditMissed?.(edit.entry, edit.text);
    }
  }, [queue, edits]);

  // The chat's tab closed mid-edit: nobody is left to let go of it.
  const gone = useRef(false);
  const latest = useRef({ queue, edits, onHold });
  latest.current = { queue, edits, onHold };
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      for (const turnId of Object.keys(latest.current.edits)) void latest.current.onHold?.(turnId, false);
    };
  }, []);

  const lists = [
    { label: waitingFor === undefined ? "Queued" : `Queued until ${waitingFor} starts`, name: "Queued messages", rows: queue.filter((entry) => !entry.held) },
    { label: "Queued for after your next message", name: "Messages queued for after your next one", rows: queue.filter((entry) => entry.held) },
  ].filter(({ rows }) => rows.length > 0);
  // Keyed by place: a list the user opened stays open when Stop, or their next message, changes what it waits for.
  return lists.map(({ rows, ...names }, index) => (
    <QueueRows
      {...names}
      key={index}
      queue={rows}
      {...(running !== undefined ? { running } : {})}
      {...(steering !== undefined ? { steering } : {})}
      {...(onSteer !== undefined ? { onSteer } : {})}
      onCancel={onCancel}
      {...(onEdit !== undefined ? { onBegin: (entry: QueuedPrompt) => void begin(entry) } : {})}
      startOpen={waitingFor !== undefined}
      editor={(entry) => {
        const edit = edits[entry.turnId];
        return edit !== undefined && (
          <QueueEditor
            edit={edit}
            onChange={(text) => patch(entry.turnId, { text })}
            onSave={() => void save(edit)}
            onCancel={() => cancel(edit.entry)}
          />
        );
      }}
    />
  ));
}

/** One of the queue's lists. A message being edited has its editor in place of its row. */
function QueueRows({
  queue,
  label,
  name,
  running,
  steering,
  startOpen,
  editor,
  onCancel,
  onBegin,
  onSteer,
}: Pick<QueueListProps, "queue" | "running" | "steering" | "onCancel" | "onSteer"> & {
  label: string;
  name: string;
  startOpen: boolean;
  editor: (entry: QueuedPrompt) => ReactNode;
  onBegin?: (entry: QueuedPrompt) => void;
}) {
  const steer = running === false
    ? { label: "Send this message now", hint: queue.length > 1 ? "Send now — the others follow" : "Send now", effect: queue.length > 1 ? "The others follow it." : "" }
    : steering === "native"
      ? { label: "Steer with this message now", hint: "Steer — the agent reads it at its next step", effect: "The agent reads it at its next step." }
      : { label: "Steer with this message now", hint: "Steer — stops the current reply and sends this now", effect: "Stops the current reply and sends this now." };
  return (
    <div className="queue-tray">
      <DockSection
        label={label}
        startOpen={startOpen}
        title={`${queue.length} queued ${queue.length === 1 ? "message" : "messages"}`}
      >
        <div className="queue-tray-list" role="list" aria-label={name}>
          {queue.map((entry, index) => editor(entry) ? (
            <div role="listitem" key={entry.turnId}>{editor(entry)}</div>
          ) : (
            <div className="queue-row" role="listitem" key={entry.turnId}>
              <span className="queue-text">
                {entry.text
                  || entry.attachments.map((attachment) => attachment.name).join(", ")
                  || (entry.references?.[0] !== undefined ? referenceText(entry.references[0]).replace(/\s+/g, " ") : "")}
              </span>
              {entry.attachments.length > 0 && <QueuedFiles files={entry.attachments} />}
              {entry.joining && <span className="queue-joining">At the next step</span>}
              {onSteer !== undefined && !entry.joining && (
                <IconButton
                  size="xs"
                  aria-label={steer.label}
                  aria-description={`Message ${index + 1}. ${steer.effect}`.trim()}
                  onClick={() => onSteer(entry.turnId)}
                  title={steer.hint}
                >
                  <CornerDownRight size={12} />
                </IconButton>
              )}
              {onBegin !== undefined && (
                <IconButton
                  size="xs"
                  aria-label="Edit queued message"
                  aria-description={`Message ${index + 1}. It waits while you edit.`}
                  onClick={() => onBegin(entry)}
                  title="Edit"
                >
                  <Pencil size={12} />
                </IconButton>
              )}
              <IconButton
                size="xs"
                aria-label="Remove from queue"
                aria-description={`Remove message ${index + 1}`}
                onClick={() => onCancel(entry.turnId)}
                title="Remove from queue"
              >
                <X size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      </DockSection>
    </div>
  );
}

// ---- @ and / suggestions ---------------------------------------------------------------------------

/** Each built-in gets the icon of what it does; the same glyph on every row read as a column of checkboxes. */
const BUILTIN_ICONS: Record<string, KleinIcon> = {
  new: SquarePen,
  clear: Eraser,
  fork: GitFork,
  review: GitCommitHorizontal,
  run: Terminal,
  model: Box,
  mode: Hand,
  effort: Gauge,
  fast: Zap,
  retry: RotateCcw,
  workflow: Workflow,
  settings: Settings,
};

/** A slash command Klein itself handles, as opposed to one sent to the agent. */
export interface BuiltinCommand {
  name: string;
  description: string;
  /** Takes text after the name, e.g. `/mode ask`. */
  argument?: string;
}

export type Suggestion =
  | { kind: "file"; match: FileMatch }
  /** An agent's model, or the agent itself, to hand work to. */
  | { kind: "model"; mention: ModelMention }
  | { kind: "machine"; option: MachineOption }
  /** Another chat, which `@` adds to the prompt's context. */
  | { kind: "thread"; thread: ThreadOption }
  | { kind: "builtin"; command: BuiltinCommand }
  /** `name` is what `/` inserts: the command's own, or namespaced when a built-in has it. */
  | { kind: "custom"; command: CustomCommand; name: string };

export function suggestionKey(suggestion: Suggestion): string {
  if (suggestion.kind === "file") return `f:${suggestion.match.path}`;
  if (suggestion.kind === "thread") return `t:${suggestion.thread.id}`;
  if (suggestion.kind === "model") return `m:${suggestion.mention.agent}:${suggestion.mention.model ?? ""}`;
  if (suggestion.kind === "machine") return `c:${suggestion.option.mention.machine}`;
  return suggestion.kind === "builtin" ? `b:${suggestion.command.name}` : `c:${suggestion.name}`;
}

/** The `@` menu's groups, in the order they're listed. */
const SECTIONS: Partial<Record<Suggestion["kind"], string>> = {
  model: "Models",
  machine: "Machines",
  thread: "Chats",
  file: "Files",
};

/**
 * What a custom command goes by after `/`. One named like a built-in would never
 * be reached, so it takes its source as a namespace (`/project:review`).
 */
export function customCommandName(command: CustomCommand, builtins: readonly BuiltinCommand[]): string {
  return builtins.some((builtin) => builtin.name === command.name) ? `${command.source}:${command.name}` : command.name;
}

export function SuggestionMenu({
  id,
  label,
  suggestions,
  selected,
  loading,
  empty,
  failed = false,
  onHover,
  onPick,
}: {
  /** The listbox's id; option ids derive from it for the textarea's aria-activedescendant. */
  id: string;
  label: string;
  suggestions: readonly Suggestion[];
  selected: number;
  /** Fetching: an empty list says so, and rows from the last query are dimmed. */
  loading: boolean;
  empty: string;
  /** `empty` explains a failure rather than a search with no hits. */
  failed?: boolean;
  onHover: (index: number) => void;
  onPick: (suggestion: Suggestion) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  // Kept inside the pane: it stays on its side, shortened to fit, unless that
  // side can't show a few rows and the other has more room.
  const [placement, setPlacement] = useState<{ side: "above" | "below"; room: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const list = listRef.current;
    const anchor = list?.parentElement;
    const pane = list?.closest(".panes");
    if (!list || !anchor || !pane) return;
    const box = anchor.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    // Its 8px offset from the composer, and 16px clear of the pane's edge.
    const room = { above: box.top - bounds.top - 24, below: bounds.bottom - box.bottom - 24 };
    const side = room.above >= Math.min(list.scrollHeight, 160) || room.above >= room.below ? "above" : "below";
    setPlacement({ side, room: Math.max(0, Math.floor(room[side])) });
  }, [suggestions.length]);
  return (
    <div
      aria-busy={loading}
      aria-label={label}
      className="suggest"
      data-side={placement?.side ?? "above"}
      data-stale={loading ? "true" : "false"}
      id={id}
      ref={listRef}
      role="listbox"
      style={placement !== undefined ? { maxHeight: `min(360px, ${placement.room}px)` } : undefined}
    >
      {suggestions.map((suggestion, index) => {
        const isSelected = index === selected;
        let icon;
        let label: string;
        let argument: string | undefined;
        let hint: string | undefined;
        if (suggestion.kind === "file") {
          icon = suggestion.match.directory ? <Folder size={14} /> : <File size={14} />;
          // The name first, then where it is: paths that share a long start stay apart.
          const path = suggestion.match.path.replace(/\/$/, "");
          const slash = path.lastIndexOf("/");
          label = path.slice(slash + 1) + (suggestion.match.directory ? "/" : "");
          hint = slash > 0 ? path.slice(0, slash) : undefined;
        } else if (suggestion.kind === "model") {
          const { mention } = suggestion;
          icon = <MentionIcon reference={mention} />;
          label = mention.label;
          const agent = PROVIDER_LABELS[mention.agent];
          hint = mention.model === undefined ? "Its default model" : mention.name === mention.label ? agent : `${mention.name} · ${agent}`;
        } else if (suggestion.kind === "machine") {
          icon = <MentionIcon reference={suggestion.option.mention} />;
          label = suggestion.option.mention.label;
          hint = suggestion.option.hint;
        } else if (suggestion.kind === "thread") {
          icon = <MessagesSquare size={14} />;
          label = suggestion.thread.title;
          // The age tells chats with the same title apart, as in the sidebar.
          const age = formatAge(Date.now() - suggestion.thread.updatedAt, true);
          hint = suggestion.thread.project !== undefined ? `${suggestion.thread.project} · ${age}` : age;
        } else if (suggestion.kind === "builtin") {
          const Icon = BUILTIN_ICONS[suggestion.command.name] ?? Terminal;
          icon = <Icon size={14} />;
          label = `/${suggestion.command.name}`;
          argument = suggestion.command.argument;
          hint = suggestion.command.description;
        } else {
          icon = <Sparkles size={14} />;
          label = `/${suggestion.name}`;
          hint = suggestion.command.description ?? `${suggestion.command.source} ${suggestion.command.kind}`;
        }
        const section = SECTIONS[suggestion.kind];
        const heading = section !== undefined && suggestions[index - 1]?.kind !== suggestion.kind ? section : undefined;
        return (
          <Fragment key={suggestionKey(suggestion)}>
          {heading !== undefined && <div className="suggest-heading" role="presentation">{heading}</div>}
          <ItemButton
            kind="row"
            aria-description={section !== undefined ? section : undefined}
            aria-selected={isSelected}
            className="suggest-item"
            data-kind={suggestion.kind}
            data-selected={isSelected ? "true" : "false"}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            onMouseDown={(event) => {
              // Keep focus (and the caret) in the textarea.
              event.preventDefault();
              onPick(suggestion);
            }}
            onMouseMove={() => onHover(index)}
          >
            <span className="suggest-icon">{icon}</span>
            <span className="suggest-label">
              {label}
              {argument !== undefined && <span className="suggest-argument"> {argument}</span>}
            </span>
            {hint !== undefined && <span className="suggest-hint"><Facts text={hint} /></span>}
          </ItemButton>
          </Fragment>
        );
      })}
      {suggestions.length === 0 && (
        <div className="suggest-empty" data-tone={failed && !loading ? "error" : undefined} role="status">
          {loading ? "Searching…" : empty}
        </div>
      )}
    </div>
  );
}
