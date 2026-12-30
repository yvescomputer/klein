import { followPointer } from "./menu.js";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CornerDownLeft,
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  FolderSearch,
  Laptop,
  Loader2,
  Pin,
  Plus,
  RotateCcw,
  Server,
  X,
} from "./icons/index.js";
import type {
  ModelInfo,
  PermissionMode,
  ProviderId,
  ProviderStatus,
  ReasoningEffort,
} from "@klein-kit/core";
import type {
  Attachment,
  AttachmentOwner,
  ConnectionInfo,
  CustomCommand,
  DirTarget,
  EarlierPrompt,
  FileMatch,
  Project,
  PromptInput,
  ServerFolder,
} from "../shared/ipc.js";
import { formatAccelerator, LOCAL_CONNECTION_ID, NO_PROJECT } from "../shared/ipc.js";
import {
  activeToken,
  customCommandName,
  expandCommand,
  findCustomCommand,
  mentionFor,
  QueueList,
  SuggestionMenu,
  useMenuPlacement,
  type BuiltinCommand,
  type Suggestion,
} from "./composer-extras.js";
import {
  buildComposerPayload,
  ComposerContextStack,
  inlineReference,
  itemReference,
  itemReferences,
  itemsInText,
  referenceItem,
  withContextItem,
  type ComposerContextDraft,
  type ComposerContextItem,
} from "./composer-context.js";
import { isBrief } from "./problems.js";
import { agentStartProblem, Recovery, useDetails, type RecoveryAgent } from "./recovery.js";
import { matchThreads, threadLabel, threadSource } from "./thread-mentions.js";
import { matchMachines, matchModels, useMentionCatalog } from "./mention-catalog.js";
import { findMentions, mentionsIn } from "../shared/mentions.js";
import { findPassages, isPassage, passageReference, referencesAfterEdit, replacePassages } from "../shared/passages.js";
import { isThreadReference, type InlineReference, type PassageReference, type Reference } from "../shared/references.js";
import type { SelectedPassage } from "./annotate.js";
import { inHiddenPane } from "./parked-pane.js";
import { PassageEditor } from "./passage-editor.js";
import {
  droppedFiles,
  errorText,
  foldersElsewhere,
  folderText,
  pasteIntent,
  planAdoption,
  sameAttachment,
  stageFiles,
  type ComposerNotice,
} from "./composer-attachments.js";
import { ComposerInput, type ComposerInputHandle } from "./composer-input.js";
import { DictationGlyph } from "./dictation-glyph.js";
import { spaced, useDictation } from "./dictation.js";
import { useDismiss, useMenuKeys } from "./hooks.js";
import { findModel, modelName, organizeModels } from "./model-list.js";
import { adoptStash, discardStash, StashMenu, useMessageStash, type StashedMessage } from "./message-stash.js";
import { recallStep, withEarlier } from "./prompt-history.js";
import {
  matchScore,
  PROVIDER_LABELS,
  connectionStatusText,
  shortenPath,
  type AgentChoice,
  type Prefill,
  type QueuedPrompt,
} from "./state.js";
import { censorSwearWords as filterSwearWords } from "../shared/profanity.js";

import { machineLine, useMachines } from "./machine-status.js";
import { Network as MachinesIcon } from "./icons/index.js";
import { Button, IconButton, ItemButton, SendButton, TextField } from "./controls.js";
import { keysFor, shortcutLabel } from "./shortcuts.js";
import { ComposerLayout } from "./ui/composer.js";
import { ModeMenu } from "./ui/mode-menu.js";
import { ModelMenu } from "./ui/model-menu.js";
import { Facts } from "./facts.js";

/** A new chat's choices, made in the composer before its session exists. */
export interface ComposerSetup {
  projects: readonly Project[];
  projectId: string;
  connections: readonly ConnectionInfo[];
  connectionId: string;
  homeDir: string;
  /** The projects, the one last used first; asked when their list opens. */
  recentProjectIds: () => readonly string[];
  onPickProject: (projectId: string) => void;
  onAddProject: () => void;
  /** On a server: folders it offers (projects, recent folders), listed after the ones added here. */
  serverFolders: readonly ServerFolder[];
  onAddServerFolder: (path: string) => void;
  onPickConnection: (connectionId: string) => void;
  onManageServers: () => void;
  machineIsolate?: boolean | undefined;
  onMachineIsolate?: ((isolate: boolean) => void) | undefined;
}

/** The agents the model menu offers, above that agent's own models. */
export interface ComposerAgents {
  /** `null` while detection runs. */
  providers: readonly ProviderStatus[] | null;
  /** In a live chat, the next message hands this conversation to the chosen agent. */
  handoff?: boolean;
  /** While the current agent is busy, explain why the other choices are unavailable. */
  blockedReason?: string;
  /** With a `choice`, the agent and its model in one step. */
  onPick: (provider: ProviderId, choice?: AgentChoice) => void;
  /** The machine the agents are on, whose models can then be offered together. */
  connectionId?: string;
  projectId?: string;
  /** The menu opened: worth checking whether agents were installed or signed in since. */
  onOpen?: () => void;
  /** Look for agents again, after one was installed or signed into. */
  onRecheck?: () => Promise<void>;
  /** The server they run on, by name; absent for this computer. */
  machine?: string | undefined;
  /** That server is out of reach. */
  offline?: boolean;
  /** Agents whose sign-in note was dismissed; it stays dismissed for later new chats. */
  signInDismissed?: ReadonlySet<ProviderId> | undefined;
  onDismissSignIn?: (provider: ProviderId) => void;
}

/** Keys a prompt passes on to the conversation above it. */
export type ThreadKey = "PageUp" | "PageDown" | "Home" | "End";

/**
 * Nobody is typing elsewhere: no dialog or palette is open, and focus isn't
 * in another field or on a sidebar row (a hidden pane may still hold it).
 */
function focusIsFree(): boolean {
  if (document.querySelector('[aria-modal="true"]') !== null) return false;
  const current = document.activeElement;
  if (current === null || current.closest('.chat[data-active="false"], .start[data-active="false"]')) return true;
  if (current.matches(".pearl-editor :is(textarea, .cm-content)")) return true;
  if (current.closest("#chats-sidebar .row, .permission")) return false;
  const field = current instanceof HTMLTextAreaElement
    || current instanceof HTMLSelectElement
    || (current instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "submit"].includes(current.type))
    || (current instanceof HTMLElement && current.isContentEditable);
  return !field;
}

interface TrayOption {
  id: string;
  label: string;
  sub?: string | undefined;
  status?: string;
  failed?: boolean;
  pinned?: boolean;
}

/** The options with `query` in their name, or when none has, in the line below: folders share most of their path. */
function matchingOptions(options: readonly TrayOption[], query: string): readonly TrayOption[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return options;
  const named = options.filter((option) => option.label.toLowerCase().includes(needle));
  return named.length > 0 ? named : options.filter((option) => option.sub?.toLowerCase().includes(needle));
}

/** One tray button and the list it opens. */
function TrayPicker({
  icon,
  purpose,
  label,
  unset = false,
  away = false,
  title,
  options,
  selectedId,
  emptyLabel,
  search,
  footers,
  onOpen,
  onSelect,
}: {
  icon: React.ReactNode;
  purpose: string;
  label: string;
  /** Nothing is picked yet: the label says what a press does, and is the whole name. */
  unset?: boolean;
  /** The chat goes to another machine, which should not be missed. */
  away?: boolean;
  title?: string | undefined;
  options: readonly TrayOption[];
  selectedId: string;
  /** Says why the list is empty, in place of a divider with nothing above it. */
  emptyLabel?: string;
  /** Shows a field that filters the list; typing on a row goes there too. */
  search?: { placeholder: string; empty: string };
  /** What the list can't answer itself, below the divider. */
  footers: readonly { label: string; icon: React.ReactNode; onSelect: () => void }[];
  onOpen?: () => void;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [listHeight, setListHeight] = useState<number>();
  const id = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = matchingOptions(options, query);
  const first = query.trim() !== "" ? shown[0] : undefined;
  const pick = (option: TrayOption) => {
    setOpen(false);
    onSelect(option.id);
  };
  const filter = (next: string) => {
    // The field stays where it is while rows come and go.
    if (query === "") setListHeight(listRef.current?.offsetHeight);
    if (next === "") setListHeight(undefined);
    setQuery(next);
    listRef.current?.scrollTo({ top: 0 });
  };
  const toggle = () => {
    if (!open) {
      filter("");
      onOpen?.();
    }
    setOpen(!open);
  };
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, wrapRef, close);
  // Chosen some other way, as Ctrl+T does: the list has nothing left to answer.
  useEffect(close, [selectedId, close]);
  const placement = useMenuPlacement(open, wrapRef, menuRef);
  const onMenuKeyDown = useMenuKeys(menuRef, open, { returnFocus: triggerRef, onClose: close, focusItem: search === undefined });
  const onKeyDown = (event: React.KeyboardEvent) => {
    const field = fieldRef.current;
    if (field !== null && !event.nativeEvent.isComposing) {
      if (event.target !== field) {
        // The key itself then lands in the field.
        if ((event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) || event.key === "Backspace") field.focus();
      } else if (event.key === "Enter") {
        event.preventDefault();
        if (first !== undefined) pick(first);
        return;
      } else if (event.key === "Escape" && query !== "") {
        event.preventDefault();
        filter("");
        return;
      } else if (event.key === "Home" || event.key === "End") {
        return;
      }
    }
    onMenuKeyDown(event);
  };
  return (
    <div className="mode-wrap tray-picker" ref={wrapRef}>
      <ItemButton
        kind="trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={unset ? label : `${purpose}: ${label}`}
        className="composer-tray-item"
        data-away={away || undefined}
        onClick={toggle}
        ref={triggerRef}
        title={title}
      >
        {icon}
        <span>{label}</span>
        <ChevronDown className="mode-caret" size={12} />
      </ItemButton>
      {open && (
        <div
          className="mode-menu tray-menu"
          data-side={placement?.side ?? "above"}
          onKeyDown={onKeyDown}
          onPointerMove={followPointer}
          ref={menuRef}
          role="dialog"
          aria-label={purpose}
          style={placement?.style}
        >
          {search !== undefined && (
            <TextField
              inline
              aria-activedescendant={first !== undefined ? `${id}-${first.id}` : undefined}
              aria-autocomplete="list"
              aria-controls={shown.length > 0 ? id : undefined}
              aria-expanded={shown.length > 0}
              aria-label={search.placeholder}
              autoFocus
              className="tray-menu-search"
              placeholder={search.placeholder}
              ref={fieldRef}
              role="combobox"
              value={query}
              onChange={(event) => filter(event.target.value)}
            />
          )}
          <div className="model-options" id={id} ref={listRef} role={shown.length ? "listbox" : undefined} aria-label={shown.length ? purpose : undefined}
            style={listHeight !== undefined ? { height: listHeight } : undefined}>
            {search !== undefined && options.length > 0 && shown.length === 0 && <div className="tray-menu-empty" role="status">{search.empty}</div>}
            {shown.map((option) => {
              const selected = option.id === selectedId;
              return (
                <ItemButton
                  kind="row"
                  aria-selected={selected}
                  aria-description={option.status}
                  className="mode-option"
                  data-active={option === first}
                  data-selected={selected ? "true" : "false"}
                  id={`${id}-${option.id}`}
                  key={option.id}
                  role="option"
                  onClick={() => pick(option)}
                >
                  {option.status !== undefined && (
                    <span
                      className="conn-dot tray-menu-dot"
                      data-error={option.failed === true ? "" : undefined}
                      data-status={option.status}
                    />
                  )}
                  <span className="mode-option-text">
                    <span className="mode-option-label">{option.label}</span>
                    {option.sub !== undefined && <span className="mode-option-blurb"><Facts text={option.sub} /></span>}
                  </span>
                  {option.pinned && (
                    <span aria-label="Pinned" className="tray-option-pin" title="Pinned">
                      <Pin size={12} />
                    </span>
                  )}
                  {selected && <Check className="mode-option-check" size={14} />}
                </ItemButton>
              );
            })}
          </div>
          {options.length > 0 ? (
            <div className="tray-menu-divider" />
          ) : (
            emptyLabel !== undefined && <div className="tray-menu-empty">{emptyLabel}</div>
          )}
          {footers.map((footer) => (
            <ItemButton
              kind="row"
              className="mode-option"
              data-menu-item
              key={footer.label}
              onClick={() => {
                setOpen(false);
                footer.onSelect();
              }}
            >
              {footer.icon}
              <span className="mode-option-text">
                <span className="mode-option-label">{footer.label}</span>
              </span>
            </ItemButton>
          ))}
        </div>
      )}
    </div>
  );
}

function connectionSub(connection: ConnectionInfo): string | undefined {
  // "This computer" above; its hostname, as the Connections dialog shows it, below.
  if (connection.kind === "local") return connection.label;
  if (connection.status === "connected") return connection.url ?? "Connected";
  return connectionStatusText(connection);
}

const NO_COMMANDS: CustomCommand[] = [];

/** Picker ids for server-offered folders; project ids are UUIDs, so they never collide. */
const SERVER_FOLDER = "server-folder:";

/** Where a new chat will run, tucked behind the composer like a tab. */
export function ComposerTray({ setup, onPicked }: { setup: ComposerSetup; onPicked: () => void }) {
  const data = useMachines();
  const view = data?.machines.find((m) => m.connection.id === setup.connectionId);
  const connection = setup.connections.find((entry) => entry.id === setup.connectionId);
  const remote = connection?.kind === "remote";
  // Only folders on the machine the chat will run on.
  const here = setup.projects.filter((entry) => entry.connectionId === (remote ? setup.connectionId : undefined));
  const project = here.find((entry) => entry.id === setup.projectId);
  // As it was when the list opened: a row never moves under the pointer.
  const [recent, setRecent] = useState<readonly string[]>([]);
  const rank = new Map(recent.map((id, index) => [id, index]));
  const place = (entry: Project) => rank.get(entry.id) ?? rank.size;
  // Pinned projects stay on top here, as in the sidebar.
  const listed = [...here].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || place(a) - place(b));
  const local = setup.connectionId === LOCAL_CONNECTION_ID;
  const projectless = local && setup.projectId === NO_PROJECT;
  // With one computer there is nothing to choose: the folder list says how to get another.
  const elsewhere = !local || setup.connections.some((entry) => entry.kind === "remote");
  const offered = remote
    ? setup.serverFolders.filter((folder) => !here.some((entry) => entry.path === folder.path))
    : [];
  return (
    <div className="composer-tray">
      <TrayPicker
        purpose="Folder"
        footers={[
          {
            label: remote ? `Browse ${connection.label}…` : "Open folder…",
            icon: remote ? <FolderSearch className="mode-option-icon" size={16} /> : <Plus className="mode-option-icon" size={16} />,
            onSelect: setup.onAddProject,
          },
          ...(elsewhere ? [] : [{
            label: "Use another computer…",
            icon: <Server className="mode-option-icon" size={16} />,
            onSelect: setup.onManageServers,
          }]),
        ]}
        emptyLabel={remote ? "No folders on this server yet" : "No folders yet"}
        {...(listed.length + offered.length > 0 ? { search: { placeholder: "Search folders", empty: "No folder matches" } } : {})}
        onOpen={() => setRecent(setup.recentProjectIds())}
        icon={projectless ? <FolderPlus size={14} /> : <Folder size={14} />}
        label={project?.name ?? (projectless ? "Add folder" : "Choose a folder")}
        unset={project === undefined}
        options={[
          ...listed.map((entry) => ({
            id: entry.id,
            label: entry.name,
            sub: remote ? entry.path : shortenPath(entry.path, setup.homeDir),
            ...(entry.pinned === true ? { pinned: true } : {}),
          })),
          ...offered.map((folder) => ({ id: `${SERVER_FOLDER}${folder.path}`, label: folder.name, sub: folder.path })),
        ]}
        selectedId={setup.projectId}
        title={project !== undefined ? (remote ? project.path : shortenPath(project.path, setup.homeDir))
          : projectless ? "Optional. Without one, Klein makes a folder for this chat." : undefined}
        onSelect={(id) => {
          if (id.startsWith(SERVER_FOLDER)) setup.onAddServerFolder(id.slice(SERVER_FOLDER.length));
          else setup.onPickProject(id);
          onPicked();
        }}
      />
      {local && project !== undefined && (
        <IconButton
          size="sm"
          aria-label={`Remove folder ${project.name}`}
          className="composer-tray-remove"
          title="Remove folder"
          onClick={() => {
            setup.onPickProject(NO_PROJECT);
            onPicked();
          }}
        >
          <X size={14} />
        </IconButton>
      )}
      {elsewhere && <TrayPicker
        purpose="Computer"
        footers={[{
          label: "Manage computers…",
          icon: <Server className="mode-option-icon" size={16} />,
          onSelect: setup.onManageServers,
        }]}
        away={remote}
        icon={remote ? <Server size={14} /> : <Laptop size={14} />}
        title={remote ? connection.label : "This computer"}
        label={remote ? connection.label : "This computer"}
        options={setup.connections.map((entry) => ({
          id: entry.id,
          label: entry.kind === "local" ? "This computer" : entry.label,
          sub: data?.machines.find((m) => m.connection.id === entry.id)?.health
            ? machineLine(data.machines.find((m) => m.connection.id === entry.id)!) : connectionSub(entry),
          status: entry.status,
          failed: entry.error !== undefined,
        }))}
        selectedId={setup.connectionId}
        onSelect={(id) => {
          setup.onPickConnection(id);
          onPicked();
        }}
      />}
      {project && remote && view?.health?.compute && setup.onMachineIsolate && <ItemButton kind="trigger" className="composer-tray-item"
        aria-pressed={setup.machineIsolate} title="Start in an isolated copy of the remote project"
        onClick={() => setup.onMachineIsolate?.(!setup.machineIsolate)}>
        <MachinesIcon size={14}/>{setup.machineIsolate ? "Isolated copy" : "In place"}
      </ItemButton>}
    </div>
  );
}

/** Why nothing moves in a chat whose server is out of reach. */
export interface ConnectionNotice {
  status: ConnectionInfo["status"];
  failed: boolean;
  text: string;
  /** Why, in the words of whatever failed. */
  detail?: string | undefined;
  action?: { label: string; run: () => void } | undefined;
}

function ConnectionLine({ notice, onActed }: { notice: ConnectionNotice; onActed: () => void }) {
  const { toggle, panel } = useDetails(notice.detail);
  return (
    <div className="queue-item connection-notice">
      <span className="conn-dot" data-error={notice.failed ? "" : undefined} data-status={notice.status} />
      <span className="queue-text" role="status">{notice.text}</span>
      {notice.action !== undefined && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            notice.action?.run();
            // The button goes once it is under way, and would take the focus with it.
            onActed();
          }}
        >
          {notice.action.label}
        </Button>
      )}
      {toggle}
      {panel}
    </div>
  );
}

/** A failed attach or send, or a note on one, above the prompt until it's dismissed or the draft changes. */
export function ComposerError({
  message,
  role,
  tone = "error",
  onDismiss,
  onRetry,
  agent,
  long,
}: {
  message: string;
  role: "alert" | "status";
  tone?: ComposerNotice["tone"];
  onDismiss?: () => void;
  /** Offered in place of Dismiss where the error stands until it's put right. */
  onRetry?: () => void;
  /** The agent it came from, for an error of one: it then says what would help. */
  agent?: RecoveryAgent | undefined;
  /** What to say in place of a long message, which then waits behind "Show details". */
  long?: string;
}) {
  const problem = agent !== undefined ? agentStartProblem(message, agent) : undefined;
  const again = onRetry !== undefined && <Button size="sm" onClick={onRetry}><RotateCcw size={12} /> Try again</Button>;
  return (
    <div className="composer-attachment-error" data-tone={tone} role={role}>
      {agent !== undefined && (problem !== undefined || !isBrief(message)) ? (
        <Recovery agent={agent} message={message} problem={problem} title={problem === undefined ? long : undefined}>{again || undefined}</Recovery>
      ) : (
        <>
          <span>{message}</span>
          {again}
        </>
      )}
      {onDismiss !== undefined && (
        <IconButton
          size="xs"
          aria-label="Dismiss"
          className="composer-context-remove"
          onClick={onDismiss}
          title="Dismiss"
        >
          <X size={14} />
        </IconButton>
      )}
    </div>
  );
}

/** The Vim mode, in one place whether or not the prompt has the focus. A narrow box shows three letters: an "I" alone reads as a caret. */
function VimMode({ name }: { name: string }) {
  return (
    <span aria-label={`Vim: ${name} mode`} className="composer-vim-mode" data-mode={name.toLowerCase()} role="img" title={`Vim: ${name} mode`}>
      {name.slice(0, 3)}<span className="composer-vim-mode-rest">{name.slice(3)}</span>
    </span>
  );
}

/** A message that starts with a command: its name and what follows. */
const COMMAND = /^\/(\S+)(?:\s+([\s\S]*))?$/;

/** What goes with a queued message once its words read `text`: a mention or passage only while it's still in them. */
function queuedItems(entry: QueuedPrompt, text: string): readonly ComposerContextItem[] {
  const drafts: ComposerContextDraft[] = [
    ...referencesAfterEdit(text, entry.references ?? []).map(referenceItem),
    ...entry.attachments.map((attachment) => ({ kind: "attachment" as const, attachment })),
  ];
  return itemsInText(drafts.reduce(withContextItem, []), text);
}

/** Narrower than this the box groups its controls: the reasoning joins the model, and Queue is an icon. */
export const COMPACT_WIDTH = 400;
/** Narrower than this the permission is only its icon, so the model keeps the room it needs. */
export const NAMED_MODE_WIDTH = 600;

export const Composer = memo(function Composer({
  followUp,
  vimMode = false,
  censorSwearWords = false,
  sessionId,
  chatId,
  running,
  mode,
  modes,
  modeUnknown = false,
  remote = false,
  chooseMode = false,
  provider,
  model,
  models,
  modelDiscoveryError,
  modelChangeSupported,
  attachmentsSupported,
  maxAttachmentBytes,
  disabled,
  disabledReason,
  waiting,
  startError,
  onStartAgain,
  focused,
  focusRequest,
  awaitingAnswer,
  initialDraft = "",
  onDraftChange,
  contextItems: heldItems,
  hasHistory = false,
  effort,
  effortSupported,
  fastMode,
  queue,
  steering,
  joinsTurns = false,
  banner,
  prefill,
  fileTarget,
  builtins: allBuiltins,
  setup,
  agents,
  history = [],
  connectionNotice,
  variant = "dock",
  pet,
  onSend,
  onSentAway,
  onAddContext,
  quotePassage,
  onQuotedChange,
  sentPassages,
  onRemoveContext,
  onHeightChange,
  onInterrupt,
  onModeChange,
  onModelChange,
  onEffortChange,
  onFastModeChange,
  onCancelQueued,
  onHoldQueued,
  onEditQueued,
  onQueuedEditMissed,
  onSteerQueued,
  onBuiltin,
  onPrefillApplied,
  onTypedChange,
  onRetryModels,
  onScrollThread,
  hiddenModels = [],
  delegates = false,
  projectId,
}: {
  followUp?: { id: string; prompt: string; reply: string } | undefined;
  vimMode?: boolean;
  censorSwearWords?: boolean;
  sessionId: string;
  chatId: string;
  running: boolean;
  mode: PermissionMode;
  /** The modes a remote server allows, when it limits them. */
  modes?: readonly PermissionMode[] | undefined;
  /** The chat hasn't said which it was left in: `mode` is a placeholder. */
  modeUnknown?: boolean;
  /** The chat runs on another computer. */
  remote?: boolean;
  /** Its machine only allows more than `mode`, so the user has to pick. */
  chooseMode?: boolean;
  provider: ProviderId | undefined;
  model: string | null;
  models: readonly ModelInfo[] | null;
  modelDiscoveryError: string | undefined;
  modelChangeSupported: boolean;
  attachmentsSupported: boolean;
  /** Per-file byte cap advertised by a remote server; falls back to MAX_ATTACHMENT_BYTES. */
  maxAttachmentBytes?: number;
  /** No live session behind this composer: input is inert. */
  disabled: boolean;
  /** Why it's inert (the chat is waking, say), shown in place of the prompt. */
  disabledReason?: string | undefined;
  /**
   * The chat's agent isn't up: it is starting, or it failed to. Typing and
   * sending work, and what is sent is held for it; what needs its session waits.
   */
  waiting?: "starting" | "failed" | undefined;
  /** Why the agent didn't start, with the way to try again. */
  startError?: string;
  onStartAgain?: () => void;
  /** Take focus — set on the active tab only, so every pane doesn't fight for it. */
  focused: boolean;
  /** Reference starts writing. Closing Find or a side chat just returns focus. */
  focusRequest?: { insert: boolean } | undefined;
  awaitingAnswer?: boolean;
  /** What was typed before this composer replaced another (an ended session swaps it out). */
  initialDraft?: string;
  /** Told of every change to the draft, so whoever keeps it can hand it back as `initialDraft`. */
  onDraftChange?: (text: string) => void;
  contextItems: readonly ComposerContextItem[];
  /** The chat already has turns, so an idle prompt is a follow-up. */
  hasHistory?: boolean;
  effort: ReasoningEffort | null;
  effortSupported: boolean;
  fastMode: boolean | undefined;
  queue: readonly QueuedPrompt[];
  /** How the agent takes a steered prompt: mid-turn, or by stopping the turn for it. */
  steering?: "native" | "emulated";
  /** A message can go into the running turn without any risk of stopping it, so Enter puts it there. */
  joinsTurns?: boolean;
  /** Shown above the input, e.g. the chat's agent desktop strip. */
  banner?: React.ReactNode;
  /**
   * Goes into the composer whenever its nonce changes (editing a message in a
   * fork, a prompt taken back from the queue), ahead of anything typed there.
   */
  prefill: Prefill | undefined;
  /** Where `@` looks for files; null when the chat's files aren't on this machine. */
  fileTarget: DirTarget | null;
  builtins: readonly BuiltinCommand[];
  /** A new chat: the tray picks where it runs. */
  setup?: ComposerSetup;
  agents?: ComposerAgents;
  /** The chat's earlier prompts, oldest first, for Up to bring back; it goes on to the project's other chats. */
  history?: readonly string[];
  /** The chat's server is out of reach; the input keeps working and says so above itself. */
  connectionNotice?: ConnectionNotice;
  /** `dock` pins it to the bottom of a chat; `hero` sits in a new chat's page. */
  variant?: "dock" | "hero";
  /** The chat's pet, perched on the composer's top edge. */
  pet?: React.ReactNode;
  /**
   * False when nothing went out (a new chat that failed to start): the draft and its files stay.
   * While a turn runs, `join` (Enter) puts it into that turn where the agent can take it there and
   * leaves it queued where not; `steer` (Ctrl/Cmd+Enter) stops the turn for it if it must.
   */
  onSend: (input: PromptInput, options?: { steer?: boolean; join?: boolean }) => Promise<void | false>;
  /** Ctrl/Cmd+Enter got its message out: on to the next chat that has something for the user. */
  onSentAway?: () => void;
  onAddContext: (draft: ComposerContextDraft) => void;
  /** Filled in here: puts a passage selected in the chat, and the comment on it, at the caret. */
  quotePassage?: React.MutableRefObject<((passage: SelectedPassage) => void) | null>;
  /** The replies and passages the message holds now, by their text. */
  onQuotedChange?: (texts: readonly string[]) => void;
  /** Passages in the chat's sent prompts, for one that is recalled. */
  sentPassages?: () => readonly PassageReference[];
  onRemoveContext: (id: string) => void;
  onHeightChange: (height: number) => void;
  onInterrupt: () => void;
  onModeChange: (mode: PermissionMode) => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: ReasoningEffort | null) => void;
  onFastModeChange: (enabled: boolean) => void;
  onCancelQueued: (turnId: string) => void;
  /** Keeps a queued prompt from starting while it is edited in its row, or lets it go. */
  onHoldQueued?: (turnId: string, held: boolean) => Promise<boolean>;
  /** Gives a queued prompt new words at its place. False when it had left the queue. */
  onEditQueued?: (turnId: string, input: PromptInput) => Promise<boolean>;
  /** A queued prompt left the queue before its edit was saved. */
  onQueuedEditMissed?: (text: string, references: readonly Reference[]) => void;
  /** Sends a queued prompt now, into the running turn if there is one. */
  onSteerQueued?: (turnId: string) => void;
  /**
   * Runs one of Klein's own slash commands: true once it ran and the draft is
   * done with, or why it couldn't, shown above the draft that stays.
   */
  onBuiltin: (name: string, args: string) => true | string;
  /** The prefill is in the composer: it's the user's now, and must not come back. */
  onPrefillApplied?: () => void;
  /** Whether the tab has an unsent or stashed draft. */
  onTypedChange?: (typed: boolean) => void;
  /** Ask the agent for its models again, after listing them failed. */
  onRetryModels?: () => void;
  /** Page or jump the conversation above, for keys the prompt has no use for. */
  onScrollThread?: (key: ThreadKey) => void;
  /** Model ids Settings left out of this agent's menu. */
  hiddenModels?: readonly string[];
  /** The chat's agent can hand work to other models and computers, so `@` offers them. */
  delegates?: boolean;
  /** The chat's project, for which computers it's shared with. */
  projectId?: string;
}) {
  const [stash, setStash] = useMessageStash();
  const [stashIndex, setStashIndex] = useState<number | null>(null);
  const heldStashKey = useRef<string | null>(null);
  useEffect(() => {
    if (!focused || disabled) setStashIndex(null);
  }, [focused, disabled]);
  const [value, setValue] = useState(initialDraft);
  const [caret, setCaret] = useState(initialDraft.length);
  /** What's attached, quoted or mentioned, as the text now stands. */
  const contextItems = useMemo(() => itemsInText(heldItems, value), [heldItems, value]);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  /** The last `@` results, with the folder and query they answer and why listing failed. */
  const [fileMatches, setFileMatches] = useState<
    { target: string; query: string; matches: FileMatch[]; error?: string } | null
  >(null);
  const [filesLoading, setFilesLoading] = useState(false);
  /** Custom commands, with the project they were read from. */
  const [commands, setCommands] = useState<{ project: string; list: CustomCommand[] } | null>(null);
  const expandingCommand = useRef(false);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  /** The file dialog is open; unlike staging, it doesn't hold up sending. */
  const [picking, setPicking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [attachmentError, setAttachmentError] = useState<ComposerNotice | undefined>(undefined);
  /** The image warning as it read when dismissed; a new image or model brings it back. */
  const [hiddenImageWarning, setHiddenImageWarning] = useState<string | undefined>(undefined);
  /** A failed send, or a slash command that couldn't run. */
  const [sendError, setSendError] = useState<ComposerNotice | undefined>(undefined);
  const [draggingFiles, setDraggingFiles] = useState<"false" | "true" | "blocked">("false");
  const attachmentOperation = useRef(0);
  const shellRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<ComposerInputHandle>(null);
  const [insertMode, setInsertMode] = useState(!vimMode);
  const [vimLabel, setVimLabel] = useState<string | undefined>(undefined);
  const [compact, setCompact] = useState(false);
  const [namesMode, setNamesMode] = useState(true);
  const draftAttachmentsRef = useRef<Attachment[]>([]);
  /** How far back Up has gone through the earlier prompts, from the newest; null when nothing is recalled. */
  const recall = useRef<number | null>(null);
  /** Prompts from the project's other chats, asked for as Up starts; `then` is an Up that came before they did. */
  const elsewhere = useRef<{ projectId: string; prompts?: readonly EarlierPrompt[]; then?: () => void } | null>(null);
  const valueNow = useRef(value);
  valueNow.current = value;
  draftAttachmentsRef.current = contextItems
    .filter((item) => item.kind === "attachment")
    .map((item) => item.attachment);

  useEffect(() => {
    setAttachmentBusy(false);
    setPicking(false);
    setAttachmentError(undefined);
    setSendError(undefined);
    setDraggingFiles("false");
    return () => {
      attachmentOperation.current += 1;
    };
  }, [sessionId]);

  // A note about the last attach belongs to that moment; leaving the tab drops it.
  useEffect(() => {
    if (!focused) setAttachmentError(undefined);
  }, [focused]);

  // A draft handed back (a reopened tab, a session that ended) is carried on
  // from its end, as a prefill is.
  useLayoutEffect(() => {
    const end = initialDraft.length;
    if (end > 0) textareaRef.current?.setSelectionRange(end, end);
  }, []);

  // Wait for the parent pane to unpark and the lazy Vim editor to exist.
  // Only readiness matters here: Escape changes the mode, not readiness.
  const ready = !vimMode || vimLabel !== undefined;
  const lastRequest = useRef(focusRequest);
  useEffect(() => {
    const requested = focusRequest !== lastRequest.current;
    lastRequest.current = focusRequest;
    if (!focused || disabled || !ready || awaitingAnswer || !focusIsFree()) return;
    if (!requested) textareaRef.current?.focusForTyping("end");
    else if (focusRequest?.insert) textareaRef.current?.focusForTyping();
    else textareaRef.current?.focus();
  }, [focused, disabled, ready, focusRequest, setup?.projectId]);

  // Async work can finish after switching chats or focusing another field.
  // Wait for the cleared draft and editable state to reach the editor.
  const [afterAction, setAfterAction] = useState<{ insert: boolean }>();
  useLayoutEffect(() => {
    if (!afterAction || !focused || disabled || awaitingAnswer || !focusIsFree()) return;
    if (afterAction.insert) textareaRef.current?.focusForTyping();
    else textareaRef.current?.focus();
  }, [afterAction]);

  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    onHeightChange(Math.ceil(shell.getBoundingClientRect().height));
    const observer = new ResizeObserver((entries) => {
      if (inHiddenPane(shell)) return;
      const entry = entries[0];
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? shell.getBoundingClientRect().height;
      onHeightChange(Math.ceil(height));
    });
    observer.observe(shell);
    return () => observer.disconnect();
  }, [onHeightChange]);

  useLayoutEffect(() => {
    const box = shellRef.current?.querySelector(".pearl");
    if (!box) return;
    // A pane out of sight has no width: it keeps what it had.
    const measure = () => {
      const { width } = box.getBoundingClientRect();
      if (width === 0) return;
      setCompact(width < COMPACT_WIDTH);
      setNamesMode(width >= NAMED_MODE_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    onDraftChange?.(value);
  }, [value]);

  useEffect(() => {
    if (prefill === undefined) return;
    // Something already typed stays, after it, rather than being replaced.
    const typed = value.trim() && value !== prefill.text ? value : "";
    const next = typed && prefill.text ? `${prefill.text}\n\n${typed}` : typed || prefill.text;
    setValue(next);
    for (const reference of prefill.references ?? []) onAddContext(referenceItem(reference));
    for (const attachment of prefill.attachments ?? []) onAddContext({ kind: "attachment", attachment });
    onPrefillApplied?.();
    const textarea = textareaRef.current;
    if (prefill.quiet) {
      const end = Math.max(0, value.length - (textarea?.selectionEnd ?? value.length));
      requestAnimationFrame(() => textareaRef.current?.setSelectionRange(next.length - end, next.length - end));
      return;
    }
    // A tab in the background gets it too, without taking focus from the one in front.
    if (!textarea || !focused || disabled || awaitingAnswer || !focusIsFree()) return;
    textarea.focusForTyping();
    const caret = prefill.text ? prefill.text.length : next.length;
    requestAnimationFrame(() => textarea.setSelectionRange(caret, caret));
    // Only a new nonce re-applies it; typing afterwards is the user's.
  }, [prefill?.nonce]);

  const hasText = value.trim().length > 0;
  const hasDraft = hasText || contextItems.length > 0;
  // Main adds referenced chats only after validating the text and files.
  const hasMessage = hasText || contextItems.some((item) => item.kind !== "thread-reference");
  // Whenever the box takes text: beside a draft, and while the agent works. Not
  // before the agent is up: going live would end the recording.
  const canDictate = focused && !disabled && waiting === undefined && !submitting;
  const dictation = useDictation(canDictate, chatId, sessionId, text => {
    const input = textareaRef.current;
    if (!input) return;
    let [start, end] = hasText ? [input.selectionStart, input.selectionEnd] : [0, value.length];
    if (start === end) start = end = insertionPoint(end);
    // Focused first, so the edit goes into the field's own undo history.
    input.focus();
    input.replaceRange(start, end, spaced(text, value.slice(0, start), value.slice(end)));
  });
  const occupied = hasDraft || stash.length > 0;
  useEffect(() => onTypedChange?.(occupied), [occupied]);

  // ---- @ files and / commands ----
  const typedToken = activeToken(value, caret);
  const atOpen = typedToken?.kind === "file" && focused && !disabled;
  const catalog = useMentionCatalog(delegates, atOpen, projectId);
  // Picked ones first: they say exactly which "Astra" was meant.
  const picked = useMemo(() => heldItems.flatMap((item) => inlineReference(item) ?? []), [heldItems]);
  const mentions = useMemo(
    () => findMentions(value, [...picked, ...catalog.models, ...catalog.machines.map((machine) => machine.mention)]),
    [value, picked, catalog.models, catalog.machines],
  );
  // The caret in a chip isn't typing a mention, nor is an "@" the quoted words have; a folder's goes on into the folder.
  const inChip = mentions.some(({ start, end, reference }) =>
    isPassage(reference)
      ? typedToken !== undefined && typedToken.start >= start && typedToken.start < end
      : caret > start && caret <= end && picked.includes(reference)
        && !("mention" in reference && reference.mention === "file" && reference.directory));
  const token = inChip && typedToken?.kind === "file" ? undefined : typedToken;
  const tokenKey = token ? `${token.kind}:${token.start}` : null;
  // Ties the textarea to the menu for screen readers, which can't see the highlight move otherwise.
  // A textarea can't take the combobox role, so it stays a textbox that autocompletes from a list.
  const suggestId = useId();
  const menuOpen =
    stashIndex === null
    && token !== undefined
    && tokenKey !== dismissed
    && !disabled
    && (!vimMode || insertMode)
    && (token.kind === "command" || fileTarget !== null || delegates || threadSource() !== undefined);
  // One still being typed is text until it's picked or passed.
  const chips = useMemo(
    () => menuOpen && token?.kind === "file" ? mentions.filter((range) => range.start !== token.start) : mentions,
    [mentions, menuOpen, token?.kind, token?.start],
  );

  // Only the last sent exchange crosses IPC. Matching a typed prefix is local.
  const [prediction, setPrediction] = useState<{ id: string; text: string } | null>(null);
  const requested = useRef<string | undefined>(undefined);
  const canSuggest = !dictation.active && stashIndex === null && focused && !disabled && !running && !submitting && queue.length === 0
    && contextItems.length === 0 && !prefill && !picking && !attachmentBusy;
  useEffect(() => {
    if (!followUp || !canSuggest || value !== "" || requested.current === followUp.id) return;
    const { id, prompt, reply } = followUp;
    requested.current = id;
    window.klein.suggestFollowUp(prompt, reply).then((text) => {
      if (text && requested.current === id) setPrediction({ id, text });
    }, () => { /* A missing suggestion leaves the usual placeholder. */ });
  }, [followUp, canSuggest, value]);
  const completion = canSuggest && insertMode && !menuOpen && caret === value.length
    && prediction && prediction.id === followUp?.id && value.length < prediction.text.length
    && prediction.text.slice(0, value.length).toLowerCase() === value.toLowerCase()
    ? prediction.text.slice(value.length) : "";

  // Escape closes the menu for the token it was in; once that token is gone
  // (sent, picked or deleted), the same spot opens it again.
  useEffect(() => {
    if (dismissed !== null && tokenKey !== dismissed) setDismissed(null);
  }, [tokenKey, dismissed]);

  const fileQuery = token?.kind === "file" && menuOpen ? token.query : undefined;
  const fileTargetKey = fileTarget ? `${fileTarget.projectId}:${fileTarget.chatId ?? ""}` : "";
  useEffect(() => {
    if (fileQuery === undefined || fileTarget === null) {
      // A later mention starts clean rather than flashing this one's list.
      setFileMatches(null);
      setFilesLoading(false);
      return;
    }
    let cancelled = false;
    setFilesLoading(true);
    const timer = setTimeout(() => {
      window.klein.listFiles(fileTarget, fileQuery).then(
        (matches) => {
          if (cancelled) return;
          setFileMatches({ target: fileTargetKey, query: fileQuery, matches });
          setFilesLoading(false);
        },
        (error: unknown) => {
          if (cancelled) return;
          setFileMatches({ target: fileTargetKey, query: fileQuery, matches: [], error: errorText(error) });
          setFilesLoading(false);
        },
      );
    }, 70);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Keyed by value: the target object is rebuilt on every render.
  }, [fileQuery, fileTargetKey]);

  // Rows for an earlier query stay while the next one loads if it only narrows
  // it, so typing doesn't flicker; they can't be picked until they're current.
  const fileRows =
    fileMatches !== null
    && fileQuery !== undefined
    && fileMatches.target === fileTargetKey
    && fileQuery.startsWith(fileMatches.query)
      ? fileMatches
      : undefined;
  const filesCurrent = fileTarget === null || (fileRows !== undefined && fileRows.query === fileQuery && !filesLoading);

  // Leave /fast available to project commands when another agent is selected.
  const builtins = useMemo(
    () => provider === "codex" ? allBuiltins : allBuiltins.filter((command) => command.name !== "fast"),
    [allBuiltins, provider],
  );
  const wantsCommands = token?.kind === "command" && menuOpen;
  const commandProject = fileTarget?.projectId;
  // Read again each time the menu opens, so new files show up and another folder's never do.
  useEffect(() => {
    if (!wantsCommands || commandProject === undefined) return;
    let cancelled = false;
    window.klein.listCommands(commandProject).then(
      (list) => {
        if (!cancelled) setCommands({ project: commandProject, list });
      },
      () => {
        if (!cancelled) setCommands({ project: commandProject, list: [] });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [wantsCommands, commandProject]);
  /** Null while they load; a remote chat's folder can't be read from here, so it has none. */
  const projectCommands =
    commandProject === undefined
      ? NO_COMMANDS
      : commands?.project === commandProject
        ? commands.list
        : null;

  // Files come last: the rest are only a few, picked by the start of a word in their name.
  const threads = threadSource();
  const threadRows =
    menuOpen && token?.kind === "file" && threads !== undefined
      ? matchThreads(threads.list(), token.query, chatId || undefined)
      : [];

  let suggestions: Suggestion[] = [];
  if (menuOpen && token?.kind === "file") {
    suggestions = [
      ...matchModels(catalog.models, token.query).map((mention): Suggestion => ({ kind: "model", mention })),
      ...matchMachines(catalog.machines, token.query).map((option): Suggestion => ({ kind: "machine", option })),
      ...threadRows.map((thread): Suggestion => ({ kind: "thread", thread })),
      ...(fileRows?.matches ?? []).map((match): Suggestion => ({ kind: "file", match })),
    ];
  } else if (menuOpen && token?.kind === "command") {
    const scored: { suggestion: Suggestion; score: number }[] = [];
    for (const command of builtins) {
      const score = matchScore(token.query, command.name);
      if (score > 0) scored.push({ suggestion: { kind: "builtin", command }, score: score + 50 });
    }
    for (const command of projectCommands ?? []) {
      const name = customCommandName(command, builtins);
      const score = Math.max(matchScore(token.query, name), matchScore(token.query, command.name));
      if (score > 0) scored.push({ suggestion: { kind: "custom", command, name }, score });
    }
    suggestions = scored.sort((a, b) => b.score - a.score).slice(0, 40).map((entry) => entry.suggestion);
  }
  const selectedIndex = Math.min(selected, Math.max(0, suggestions.length - 1));

  useEffect(() => setSelected(0), [tokenKey, token?.query]);

  const replaceToken = (replacement: string) => {
    if (!token) return;
    const next = value.slice(0, token.start) + replacement + value.slice(caret);
    const at = token.start + replacement.length;
    setValue(next);
    setCaret(at);
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(at, at));
  };

  /** Puts a mention where its `@query` was, and keeps what it stands for beside the text. */
  const insertMention = (reference: InlineReference) => {
    const spaced = /^\s/.test(value.slice(caret));
    const goesOn = "mention" in reference && reference.mention === "file" && reference.directory === true;
    replaceToken(`@${reference.label}${spaced || goesOn ? "" : " "}`);
    onAddContext(referenceItem(reference));
  };

  // ---- passages quoted in the text ----
  const [openPassage, setOpenPassage] = useState<{ start: number; reference: PassageReference; pill: DOMRect } | null>(null);
  const heldPassages = picked.filter(isPassage);

  /** Where text put in at the cursor goes, for a cursor at `at`. */
  const insertionPoint = (at: number) => {
    // Vim's cursor is on a character, so at the end of a line the end is one further.
    if (vimMode && !insertMode && at < value.length && value[at] !== "\n" && /^(?:\n|$)/.test(value.slice(at + 1))) at += 1;
    return mentions.find((range) => at > range.start && at < range.end)?.end ?? at;
  };

  /** Puts words at the cursor, a space either side of them. With `focus` it's an edit Undo takes back. */
  const insertAtCursor = (text: string, focus: boolean) => {
    const input = textareaRef.current;
    const at = insertionPoint(Math.min(input?.selectionEnd ?? value.length, value.length));
    const inserted = `${at === 0 || /\s/.test(value[at - 1]!) ? "" : " "}${text} `;
    const end = value[at] === " " ? at + 1 : at;
    setStashIndex(null);
    recall.current = null;
    if (input && focus && focused && !disabled && !submitting && !awaitingAnswer
      && (focusIsFree() || document.activeElement?.closest(".annotate-pill"))) {
      // Focused first, so the edit goes into the field's own undo history.
      input.focusForTyping();
      input.replaceRange(at, end, inserted);
      return;
    }
    setValue(value.slice(0, at) + inserted + value.slice(end));
    setCaret(at + inserted.length);
    requestAnimationFrame(() => textareaRef.current?.setSelectionRange(at + inserted.length, at + inserted.length));
  };

  if (quotePassage !== undefined) {
    quotePassage.current = ({ text, note, focus }) => {
      const reference = passageReference(text, note, heldPassages);
      onAddContext(referenceItem(reference));
      insertAtCursor(reference.label, focus);
    };
  }

  const quoted = contextItems.flatMap((item) => (item.kind === "message-reference" ? [item.text] : []));
  const quotedKey = JSON.stringify(quoted);
  useEffect(() => onQuotedChange?.(quoted), [quotedKey]);

  /** Where the opened passage is now, if it's still there. */
  const openedAt = openPassage === null ? undefined
    : mentions.find(({ start, reference }) => start === openPassage.start && reference.label === openPassage.reference.label);
  useEffect(() => {
    if (openPassage !== null && (openedAt === undefined || !focused || disabled || submitting)) setOpenPassage(null);
  }, [openPassage, openedAt, focused, disabled, submitting]);

  const replaceOpened = (text: string, end = openedAt!.end) => {
    const input = textareaRef.current;
    input?.focus();
    input?.replaceRange(openedAt!.start, end, text);
  };
  const notePassage = (note: string) => {
    if (openedAt === undefined || openPassage === null) return;
    const { reference } = openPassage;
    if (note.trim() === (reference.note ?? "")) return;
    // The passage as it was stays with the composer too, for undo.
    const next = passageReference(reference.text, note, heldPassages);
    onAddContext(referenceItem(next));
    replaceOpened(next.label);
  };
  const removePassage = () => {
    if (openedAt === undefined) return;
    // With the space after it, when there's one before it or it starts the line.
    const spaced = value[openedAt.end] === " " && (openedAt.start === 0 || /\s/.test(value[openedAt.start - 1]!));
    replaceOpened("", openedAt.end + (spaced ? 1 : 0));
    setOpenPassage(null);
  };

  /** The draft is cleared only once a built-in has run; otherwise it stays, with the reason. */
  const runBuiltin = (name: string, args: string) => {
    const outcome = onBuiltin(name, args);
    if (outcome === true) {
      setValue("");
      setCaret(0);
      setSendError(undefined);
    } else {
      setSendError({ message: outcome, tone: "warning" });
    }
  };

  /** Tab completes a built-in's name rather than running it, as Enter does. */
  const pick = (suggestion: Suggestion, complete = false) => {
    // Both mouse and keyboard can reach rows retained from an earlier query.
    if (suggestion.kind === "file" && !filesCurrent) return;
    if (suggestion.kind === "model") {
      insertMention(suggestion.mention);
      return;
    }
    if (suggestion.kind === "machine") {
      insertMention(suggestion.option.mention);
      return;
    }
    if (suggestion.kind === "thread") {
      const { id, title } = suggestion.thread;
      const known = picked.find((reference) => isThreadReference(reference) && reference.thread === id);
      const label = known?.label ?? threadLabel(title, picked.map((reference) => reference.label));
      insertMention({ thread: id, title, label });
      return;
    }
    if (suggestion.kind === "file") {
      const { path, directory } = suggestion.match;
      // A folder with a space keeps its quote open to go on into it: no chip until something in it is picked.
      const label = mentionFor(suggestion.match).trimEnd().slice(1);
      if (directory && label.startsWith('"')) replaceToken(`@${label}`);
      else insertMention({ mention: "file", label, path, ...(directory ? { directory: true } : {}) });
      return;
    }
    if (suggestion.kind === "builtin") {
      if (suggestion.command.argument === undefined && !complete) runBuiltin(suggestion.command.name, "");
      else replaceToken(`/${suggestion.command.name} `);
      return;
    }
    replaceToken(`/${suggestion.name} `);
  };

  const stashShortcut = formatAccelerator("CmdOrCtrl+S", document.body.dataset["platform"] ?? "linux");
  const stashDisabled = disabled || submitting || picking || attachmentBusy;
  const stashSelection = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const selection = stashSelection.current;
    stashSelection.current = null;
    if (!focused || !selection || disabled || awaitingAnswer || !focusIsFree()) return;
    textareaRef.current?.focusForTyping();
    textareaRef.current?.setSelectionRange(selection.start, selection.end);
  }, [stash]);

  const lookElsewhere = () => {
    if (projectId === undefined || projectId === "") {
      elsewhere.current = null;
      return;
    }
    // A held key asks once.
    if (elsewhere.current?.projectId === projectId && elsewhere.current.prompts === undefined) return;
    const asked: NonNullable<typeof elsewhere.current> = { projectId };
    elsewhere.current = asked;
    void window.klein.earlierPrompts(projectId, chatId).catch(() => []).then((prompts) => {
      asked.prompts = prompts;
      if (elsewhere.current === asked) asked.then?.();
    });
  };

  /** Up or Down through the earlier prompts from the one recalled, if there is one that way. */
  const recallPrompt = (direction: "older" | "newer"): boolean => {
    const earlier = elsewhere.current?.prompts ?? [];
    const step = recallStep(withEarlier(history, earlier), recall.current, direction);
    if (step === undefined) return false;
    recall.current = step.at;
    // A recalled prompt ending in an @mention or /command doesn't open
    // the menu, or it would take over Up, Down and Enter.
    const recalledToken = activeToken(step.text, step.text.length);
    setDismissed(recalledToken ? `${recalledToken.kind}:${recalledToken.start}` : null);
    const passages = step.at === null || step.at < history.length
      ? sentPassages?.()
      : earlier.find(({ text }) => text === step.text)?.passages;
    for (const { reference } of findPassages(step.text, passages ?? [])) onAddContext(referenceItem(reference));
    setValue(step.text);
    setCaret(step.text.length);
    requestAnimationFrame(() =>
      textareaRef.current?.setSelectionRange(step.text.length, step.text.length),
    );
    return true;
  };

  const applyStash = (next: StashedMessage[], text: string, start: number, end = start) => {
    recall.current = null;
    stashSelection.current = { start, end };
    setStashIndex(null);
    setStash(next);
    setValue(text);
    setCaret(start);
    setAttachmentError(undefined);
    setSendError(undefined);
  };

  const restoreStashed = async (message: StashedMessage) => {
    if (!focused || stashDisabled) return;
    let incoming = message.context;
    if (message.owner !== chatId && incoming.some((item) => item.kind === "attachment")) {
      if (waiting !== undefined) {
        setAttachmentError({ message: "Its files can be attached once the chat is running.", tone: "warning" });
        return;
      }
      const operation = ++attachmentOperation.current;
      setSubmitting(true);
      try {
        incoming = await adoptStash(message, sessionId);
        if (operation !== attachmentOperation.current) {
          discardStash({ ...message, owner: chatId, context: incoming });
          return;
        }
      } catch (error) {
        setAttachmentError({ message: errorText(error), tone: "error" });
        return;
      } finally {
        setSubmitting(false);
      }
    }
    for (const item of incoming) {
      if (item.kind === "attachment" && draftAttachmentsRef.current.some((file) => sameAttachment(file, item.attachment))) {
        if (!draftAttachmentsRef.current.some((file) => file.path === item.attachment.path)) {
          void window.klein.discardAttachment(chatId, item.attachment).catch(() => undefined);
        }
      } else onAddContext(item);
    }
    const remaining = stash.filter((entry) => entry !== message);
    if (!hasText && vimMode) applyStash(remaining, message.text, message.text.length);
    else if (!hasText) applyStash(remaining, message.text, message.start, message.end);
    else {
      const combined = message.text ? `${value.trimEnd()}\n\n${message.text}` : value;
      applyStash(remaining, combined, combined.length);
    }
  };

  const stashDraft = () => {
    if (!focused || stashDisabled) return;
    if (!hasDraft) {
      if (stash.length === 1) void restoreStashed(stash[0]!);
      else setStashIndex(stashIndex === null ? 0 : null);
      return;
    }
    const message: StashedMessage = {
      id: crypto.randomUUID(), text: value, context: contextItems, owner: chatId, createdAt: Date.now(),
      start: textareaRef.current?.selectionStart ?? value.length,
      end: textareaRef.current?.selectionEnd ?? value.length,
    };
    // Detach without discarding staged files. They still belong to the tab.
    for (const item of heldItems) onRemoveContext(item.id);
    applyStash([message, ...stash], "", 0);
  };

  const deleteStashed = (message: StashedMessage) => {
    if (stashDisabled) return;
    discardStash(message);
    const remaining = stash.filter((entry) => entry !== message);
    setStash(remaining);
    setStashIndex(remaining.length ? Math.min(stashIndex ?? 0, remaining.length - 1) : null);
    textareaRef.current?.focus();
  };

  // Handle drawer navigation before Vim or prompt history. A held Enter after
  // restoring must never send the restored message.
  const onStashKey = (event: React.KeyboardEvent) => {
    if (!event.repeat) heldStashKey.current = null;
    if (heldStashKey.current === event.key) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (stashIndex === null || event.nativeEvent.isComposing || event.altKey || event.shiftKey) return;
    const mod = event.ctrlKey || event.metaKey;
    const message = stash[stashIndex];
    if (event.key === "Escape") {
      setStashIndex(null);
      textareaRef.current?.focus();
    } else if (!mod && (event.key === "ArrowDown" || event.key === "ArrowUp") && message) {
      setStashIndex((stashIndex + (event.key === "ArrowDown" ? 1 : -1) + stash.length) % stash.length);
    } else if (!mod && event.key === "Enter" && message) {
      if ((event.target as Element).closest(".stash-delete, .stash-badge")) return;
      heldStashKey.current = event.key;
      if (!event.repeat) void restoreStashed(message);
    } else if (mod && event.key === "Backspace" && message) {
      heldStashKey.current = event.key;
      if (!event.repeat) deleteStashed(message);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** `typed` with one of the project's own commands written out, unless the agent runs it itself. */
  const expandTyped = (typed: string, list: readonly CustomCommand[] | null): string => {
    const [, name = "", args = ""] = COMMAND.exec(typed.trim()) ?? [];
    const custom = findCustomCommand(list ?? NO_COMMANDS, name);
    // A namespaced one is expanded too: under its bare name Claude Code may
    // run its own built-in of that name instead.
    return custom && (provider !== "claude" || !custom.readByClaude || custom.name !== name)
      ? expandCommand(custom, args.trim())
      : typed;
  };

  /** What goes out for `typed`, `text` being that with its command written out, and what goes with it. */
  const payloadFor = (
    typed: string,
    text: string,
    items: readonly ComposerContextItem[],
    picked: readonly InlineReference[],
  ): PromptInput => {
    const words = censorSwearWords ? filterSwearWords : (part: string) => part;
    // A passage's comment is in its label too; the passage itself is the agent's.
    const cleaned = new Map<string, PassageReference>();
    const payloadItems = censorSwearWords
      ? items.map((item) => {
          if (item.kind !== "message-reference" || item.note === undefined) return item;
          const note = words(item.note);
          if (item.label === undefined) return { ...item, note };
          const passage = passageReference(item.text, note, [...cleaned.values()]);
          cleaned.set(item.label, passage);
          return { ...item, ...passage };
        })
      : items;
    const relabel = (part: string) =>
      replacePassages(part, items.flatMap((item) => itemReference(item) ?? []), ({ label }) => cleaned.get(label)?.label ?? label, words);
    const payloadText = relabel(text);
    const payloadTyped = relabel(typed);
    // Names typed out in full count as much as picked ones.
    const written = mentionsIn(typed, [...picked, ...catalog.models, ...catalog.machines.map((machine) => machine.mention)])
      .filter((reference) => !picked.includes(reference));
    return buildComposerPayload(payloadItems, payloadText, payloadTyped, written);
  };

  const saveQueued = async (entry: QueuedPrompt, typed: string): Promise<boolean> => {
    let list = projectCommands;
    if (list === null && commandProject !== undefined && COMMAND.test(typed)) {
      list = await window.klein.listCommands(commandProject).catch(() => []);
    }
    const items = queuedItems(entry, typed);
    const input = payloadFor(typed, expandTyped(typed, list), items, items.flatMap((item) => inlineReference(item) ?? []));
    return (await onEditQueued?.(entry.turnId, { ...input, ...(entry.from !== undefined ? { from: entry.from } : {}) })) ?? false;
  };

  // An agent runs its own slash commands as turns of their own, so those wait for this one to end.
  const joins = running && joinsTurns && !/^\/[^\s/]+(\s|$)/.test(value.trim());
  const queueKeys = shortcutLabel("Alt+Enter");

  /**
   * `away` (Ctrl/Cmd+Enter): send at once, into a running turn too, and leave for the next chat.
   * `queue` (Alt+Enter): after the running turn, also where Enter puts it into that turn.
   */
  const submit = async (how?: "away" | "queue") => {
    const away = how === "away";
    // Klein's own commands never reach the agent; custom ones are expanded
    // unless the agent runs them itself (Claude Code reads its own commands and skills).
    const command = COMMAND.exec(value.trim());
    let text = value;
    if (command) {
      const [, name = "", rawArgs = ""] = command;
      const args = rawArgs.trim();
      const builtin = builtins.find((entry) => entry.name === name);
      if (builtin) {
        runBuiltin(name, args);
        return;
      }
      let list = projectCommands;
      // A pasted command never opened the menu, so its list may not be read yet.
      if (list === null && commandProject !== undefined) {
        if (expandingCommand.current) return;
        expandingCommand.current = true;
        // Locked like a send, so what goes out is what's in the box.
        setSubmitting(true);
        try {
          list = await window.klein.listCommands(commandProject).catch(() => []);
        } finally {
          expandingCommand.current = false;
          setSubmitting(false);
        }
        setCommands({ project: commandProject, list });
      }
      text = expandTyped(value, list);
    }
    const input = payloadFor(value, text, contextItems, picked);
    if (
      (!input.text && input.attachments.length === 0)
      || disabled
      || attachmentBusy
      || submitting
    ) return;
    setSubmitting(true);
    setAttachmentError(undefined);
    setSendError(undefined);
    // Files picked while it sends stay for the next message.
    const sent = heldItems;
    let out = false;
    try {
      const options = away ? { steer: true } : joins && how !== "queue" ? { join: true } : undefined;
      if ((await (options ? onSend(input, options) : onSend(input))) === false) return;
      out = true;
      setValue("");
      setCaret(0);
      for (const item of sent) onRemoveContext(item.id);
    } catch (error) {
      setSendError({ message: errorText(error), tone: "error" });
    } finally {
      setSubmitting(false);
      // Sent with the button: the next follow-up is typed straight away.
      setAfterAction({ insert: out });
    }
    // Only once it is out: a message that failed keeps the user here, with why.
    if (away && out) onSentAway?.();
  };

  const modelList = useMemo(() => organizeModels(models), [models]);
  const shownModel = useMemo(
    () => findModel(modelList, model) ?? (model === null ? modelList.fallback : undefined),
    [modelList, model],
  );
  // Unknown (undefined) is not a no: most agents don't say.
  const imageWarning = shownModel?.supportsImages === false
    ? `${modelName(shownModel)} can't read images.`
    : undefined;
  // Stays while it's true: gone once the model can read them or the images are.
  const draftImages = draftAttachmentsRef.current.filter((attachment) => attachment.kind === "image");
  const imageWarningKey = imageWarning !== undefined && draftImages.length > 0
    ? [imageWarning, ...draftImages.map((attachment) => attachment.path)].join("\n")
    : undefined;
  const showImageWarning = imageWarningKey !== undefined && imageWarningKey !== hiddenImageWarning;

  // A new chat set on an agent that says it isn't signed in starts anyway (its
  // check can be wrong), but says how to sign in first.
  const agentStatus = agents?.providers?.find((status) => status.provider === provider);
  const showSignInNote = setup !== undefined && provider !== undefined
    && agentStatus?.installed === true && agentStatus.authenticated === false
    && agents?.signInDismissed?.has(provider) !== true;
  /** The agent behind what is shown here, for errors that say how to go on. */
  const recovering: RecoveryAgent | undefined = provider !== undefined && agents !== undefined
    ? {
        provider, status: agentStatus, machine: agents.machine, offline: agents.offline === true, model,
        canChooseModel: waiting === undefined && !disabled,
        ...(agents.onRecheck !== undefined ? { onRecheck: agents.onRecheck } : {}),
      }
    : undefined;
  const dismissSignIn = () => {
    if (provider !== undefined) agents?.onDismissSignIn?.(provider);
  };

  const agentName = provider !== undefined ? PROVIDER_LABELS[provider] : "the agent";
  const askHint = "Ask anything. @ to mention, / for commands";

  // After a pick from one of the card's menus, typing goes on in the prompt
  // rather than on the button the menu hands focus back to.
  const backToPrompt = () => requestAnimationFrame(() => textareaRef.current?.focus());

  const noFolder = setup !== undefined
    && !(setup.connectionId === LOCAL_CONNECTION_ID && setup.projectId === NO_PROJECT)
    && !setup.projects.some((entry) => entry.id === setup.projectId);

  const failAttachment = (message: string) => setAttachmentError({ message, tone: "error" });
  // A new chat's files wait under its draft id (`chatId` here) until its first prompt starts it.
  const owner: AttachmentOwner = setup !== undefined ? { draftId: chatId } : { sessionId };

  const adoptAttachments = (incoming: readonly Attachment[]) => {
    // The live draft: tiles may have been removed or sent while the dialog was open.
    const plan = planAdoption(draftAttachmentsRef.current, incoming);
    for (const attachment of plan.discard) {
      void window.klein.discardAttachment(chatId, attachment).catch(() => undefined);
    }
    for (const attachment of plan.keep) onAddContext({ kind: "attachment", attachment });
    if (vimMode && plan.keep.length > 0) setAfterAction({ insert: true });
    setAttachmentError(plan.notice);
  };

  /** Files staged for an abandoned or superseded operation are thrown away. */
  const settleStaged = (operation: number, staged: readonly Attachment[]) => {
    if (operation === attachmentOperation.current) {
      adoptAttachments(staged);
      return;
    }
    for (const attachment of staged) {
      void window.klein.discardAttachment(chatId, attachment).catch(() => undefined);
    }
  };

  /** A dialog left open, behind Klein or forgotten, no longer holds the composer. */
  const abandonPick = () => {
    attachmentOperation.current += 1;
    setPicking(false);
  };

  const pickAttachments = async () => {
    if (picking) {
      abandonPick();
      return;
    }
    if (attachmentBlockReason() !== undefined) return;
    const operation = ++attachmentOperation.current;
    setPicking(true);
    setAttachmentError(undefined);
    try {
      settleStaged(operation, await window.klein.pickAttachments(owner));
    } catch (error) {
      if (operation === attachmentOperation.current) failAttachment(errorText(error));
    } finally {
      if (operation === attachmentOperation.current) setPicking(false);
    }
  };

  const stageDroppedFiles = async (files: readonly File[]) => {
    if (attachmentBlockReason() !== undefined || files.length === 0) return;
    const operation = ++attachmentOperation.current;
    setAttachmentBusy(true);
    setAttachmentError(undefined);
    try {
      const result = await stageFiles(owner, files, draftAttachmentsRef.current, maxAttachmentBytes);
      if (result.attachments.length > 0) settleStaged(operation, result.attachments);
      if (result.notice !== undefined && operation === attachmentOperation.current) {
        setAttachmentError(result.notice);
      }
    } catch (error) {
      if (operation === attachmentOperation.current) failAttachment(errorText(error));
    } finally {
      if (operation === attachmentOperation.current) setAttachmentBusy(false);
    }
  };

  /** Files copied in a file manager whose bytes the clipboard didn't carry. */
  const importPastedPaths = async (paths: readonly string[]) => {
    if (attachmentBlockReason() !== undefined) return;
    const operation = ++attachmentOperation.current;
    setAttachmentBusy(true);
    setAttachmentError(undefined);
    try {
      settleStaged(operation, await window.klein.importAttachments(owner, [...paths]));
    } catch (error) {
      if (operation === attachmentOperation.current) failAttachment(errorText(error));
    } finally {
      if (operation === attachmentOperation.current) setAttachmentBusy(false);
    }
  };

  const removeContext = (id: string) => {
    const item = contextItems.find((candidate) => candidate.id === id);
    onRemoveContext(id);
    if (item?.kind !== "attachment") return;
    setAttachmentError(undefined);
    void window.klein.discardAttachment(chatId, item.attachment).catch((error: unknown) => {
      onAddContext({ kind: "attachment", attachment: item.attachment });
      failAttachment(errorText(error));
    });
  };

  // Most specific first: a chat that is still waking can't take files yet,
  // whatever its agent turns out to support.
  const attachmentBlockReason = (): string | undefined => {
    if (disabled || waiting !== undefined) {
      if (setup === undefined) return "Files can be attached once the chat is running.";
      return noFolder ? "Choose a folder first." : provider === undefined ? "Pick an agent first." : "Wait for the chat to start.";
    }
    if (attachmentBusy || picking || submitting) return "Wait for the current attachment operation to finish.";
    if (!attachmentsSupported) {
      return `${provider !== undefined ? PROVIDER_LABELS[provider] : "This agent"} doesn't accept attachments.`;
    }
    return undefined;
  };
  const dropBlockReason = draggingFiles === "blocked" ? attachmentBlockReason() : undefined;

  /** Names dropped folders at the cursor, or says why it can't. */
  const mentionFolders = async (folders: File[]): Promise<ComposerNotice | undefined> => {
    const remote = setup !== undefined ? setup.connectionId !== LOCAL_CONNECTION_ID : fileTarget === null;
    if (remote) return foldersElsewhere(folders);
    try {
      const named = (await window.klein.placeFolders(fileTarget, folders)).map(folderText);
      for (const { mention } of named) if (mention !== undefined) onAddContext(referenceItem(mention));
      // The text as it is now, not as it was at the drop.
      dropRef.current.insert(named.map(({ text }) => text).join(" "), true);
      return undefined;
    } catch (error) {
      return { message: errorText(error), tone: "error" };
    }
  };

  const acceptDrop = async (transfer: DataTransfer) => {
    setDraggingFiles("false");
    const { files, folders } = droppedFiles(transfer);
    const blocked = attachmentBlockReason();
    // A folder is only words in the message, so it needs no more than a message box in use.
    const mentionable = folders.length > 0 && !disabled && !submitting;
    // First, as a change to the text clears what is said about the files.
    const notice = mentionable ? await mentionFolders(folders) : undefined;
    if (blocked !== undefined && (files.length > 0 || !mentionable)) failAttachment(blocked);
    else if (files.length > 0) await stageDroppedFiles(files);
    else setAttachmentError(undefined);
    if (notice !== undefined) setAttachmentError((current) => current ?? notice);
  };
  const dropRef = useRef({ blocked: attachmentBlockReason, accept: acceptDrop, insert: insertAtCursor });
  dropRef.current = { blocked: attachmentBlockReason, accept: acceptDrop, insert: insertAtCursor };

  // Files dropped anywhere on the chat, or on a new chat's page, land here: the
  // card is a small target, and a drop beside it would otherwise do nothing.
  useEffect(() => {
    const zone = shellRef.current?.closest<HTMLElement>(".chat, .start") ?? shellRef.current;
    if (!zone) return;
    // Chromium lets an image dragged within the page (a preview, one in the
    // thread) carry itself as a file; only files from outside are attached.
    let fromPage = false;
    const onDragStart = () => {
      fromPage = true;
    };
    const onDragEnd = () => {
      fromPage = false;
    };
    const carriesFiles = (event: DragEvent) => !fromPage && event.dataTransfer?.types.includes("Files") === true;
    const onDragEnter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDraggingFiles(dropRef.current.blocked() === undefined ? "true" : "blocked");
    };
    const onDragLeave = (event: DragEvent) => {
      if (!zone.contains(event.relatedTarget as Node | null)) setDraggingFiles("false");
    };
    const onDragOver = (event: DragEvent) => {
      if (!carriesFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      // Even a blocked drop is accepted, so it can say why nothing was attached.
      event.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (event: DragEvent) => {
      if (!carriesFiles(event) || !event.dataTransfer) return;
      event.preventDefault();
      void dropRef.current.accept(event.dataTransfer);
    };
    document.addEventListener("dragstart", onDragStart, true);
    document.addEventListener("dragend", onDragEnd, true);
    zone.addEventListener("dragenter", onDragEnter);
    zone.addEventListener("dragleave", onDragLeave);
    zone.addEventListener("dragover", onDragOver);
    zone.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragstart", onDragStart, true);
      document.removeEventListener("dragend", onDragEnd, true);
      zone.removeEventListener("dragenter", onDragEnter);
      zone.removeEventListener("dragleave", onDragLeave);
      zone.removeEventListener("dragover", onDragOver);
      zone.removeEventListener("drop", onDrop);
    };
  }, []);

  const dictationButton = (
    <SendButton
      aria-label={dictation.label}
      title={dictation.active ? "" : `Dictate in English with Whisper and "S1-mini" by "Superwhisper"  ${keysFor("dictate")}`}
      disabled={!canDictate}
      onClick={dictation.click}
    >
      <DictationGlyph phase={dictation.phase} stream={dictation.stream} />
    </SendButton>
  );

  const suggestionMenu = menuOpen && (
    <SuggestionMenu
      empty={
        token?.kind !== "file"
          ? "No matching commands"
          : fileRows?.error !== undefined
            ? `Couldn't list files: ${fileRows.error}`
            : fileTarget === null ? "No matches" : "No matching files"
      }
      failed={token?.kind === "file" && fileRows?.error !== undefined}
      loading={token?.kind === "file" ? !filesCurrent : projectCommands === null}
      id={suggestId}
      label={token?.kind !== "file" ? "Commands" : "Mentions"}
      selected={selectedIndex}
      suggestions={suggestions}
      onHover={setSelected}
      onPick={pick}
    />
  );

  return (
    <>
    {openPassage !== null && openedAt !== undefined && (
      <PassageEditor
        key={openPassage.reference.label}
        note={openPassage.reference.note ?? ""}
        pill={openPassage.pill}
        text={openPassage.reference.text}
        onClose={(back) => {
          setOpenPassage(null);
          if (back) textareaRef.current?.focus();
        }}
        onNote={notePassage}
        onRemove={removePassage}
      />
    )}
    <ComposerLayout
      rootRef={shellRef}
      onKeyDownCapture={onStashKey}
      variant={variant}
      compact={compact}
      disabled={disabled}
      hasTray={setup !== undefined}
      dragging={draggingFiles}
      dropLabel={dropBlockReason !== undefined ? `Can't attach here. ${dropBlockReason}` : "Drop to attach"}
      pet={pet}
      suggestions={suggestionMenu}
      connection={connectionNotice !== undefined && (
              <div className="queue"><ConnectionLine notice={connectionNotice} onActed={backToPrompt} /></div>
            )}
      banner={banner}
      queue={<QueueList
              queue={queue}
              running={running}
              onCancel={onCancelQueued}
              {...(steering !== undefined ? { steering } : {})}
              {...(onEditQueued !== undefined ? { onEdit: saveQueued } : {})}
              {...(onHoldQueued !== undefined ? { onHold: onHoldQueued } : {})}
              onEditMissed={(entry, text) => onQueuedEditMissed?.(text, itemReferences(queuedItems(entry, text)))}
              onEditDone={(entry, rejoin) => {
                backToPrompt();
                // It was on its way into this turn: there it goes again.
                if (rejoin) onSteerQueued?.(entry.turnId);
              }}
              {...(onSteerQueued !== undefined ? { onSteer: onSteerQueued } : {})}
              waitingFor={waiting === "starting" ? agentName : undefined}
            />}
      tray={setup !== undefined && <ComposerTray setup={setup} onPicked={backToPrompt} />}
      stash={<StashMenu
            messages={stash}
            selected={stashIndex}
            onSelect={setStashIndex}
            shortcut={stashShortcut}
            disabled={stashDisabled}
            onRestore={restoreStashed}
            onDiscard={deleteStashed}
          />}
      context={<ComposerContextStack
            disabled={submitting}
            imageWarning={imageWarning}
            items={contextItems}
            onRemove={removeContext}
          />}
      errors={<>
          <span className="visually-hidden" role="status">{dictation.status}</span>
          {startError !== undefined && <ComposerError agent={recovering} long={`${recovering !== undefined ? PROVIDER_LABELS[recovering.provider] : "The agent"} couldn't start.`} message={startError} role="alert" onRetry={onStartAgain!} />}
          {dictation.error && (
            <ComposerError message={dictation.error} role="alert" onDismiss={dictation.cancel} />
          )}
          {sendError !== undefined && (
            <ComposerError
              agent={recovering}
              long="Your message wasn't sent."
              message={sendError.message}
              role="alert"
              tone={sendError.tone}
              onDismiss={() => setSendError(undefined)}
            />
          )}
          {attachmentError !== undefined && (
            <ComposerError
              message={attachmentError.message}
              role="status"
              tone={attachmentError.tone}
              onDismiss={() => setAttachmentError(undefined)}
            />
          )}
          {showSignInNote && recovering !== undefined && (
            <div className="composer-attachment-error" data-tone="warning" role="group" aria-label="Sign-in">
              <Recovery
                agent={recovering}
                problem="sign-in"
                title={`${PROVIDER_LABELS[provider]} may be signed out.`}
              />
              <IconButton size="xs" aria-label="Dismiss" className="composer-context-remove" onClick={dismissSignIn}>
                <X size={14} />
              </IconButton>
            </div>
          )}
          {showImageWarning && (
            <ComposerError
              message={`${imageWarning} Pick a model that can, or remove the image.`}
              role="status"
              tone="warning"
              onDismiss={() => setHiddenImageWarning(imageWarningKey)}
            />
          )}
      </>}
      editor={<ComposerInput
              vimMode={vimMode}
              completion={completion}
              mentions={chips}
              onOpenPassage={(start, pill) => {
                const range = mentions.find((entry) => entry.start === start);
                if (range !== undefined && isPassage(range.reference)) setOpenPassage({ start, reference: range.reference, pill });
              }}
              onDismissCompletion={() => setPrediction(null)}
              onInsertModeChange={setInsertMode}
              onVimModeChange={setVimLabel}
              aria-activedescendant={
                menuOpen && suggestions.length > 0 ? `${suggestId}-${selectedIndex}` : undefined
              }
              aria-autocomplete="list"
              aria-busy={submitting}
              aria-controls={menuOpen ? suggestId : undefined}
              aria-label="Message"
              disabled={disabled}
              // Read-only, not disabled, while it sends: a disabled field drops focus.
              readOnly={submitting}
              placeholder={dictation.active ? "" :
                setup !== undefined
                  ? provider === undefined && agents?.providers != null && !agents.providers.some((status) => status.installed)
                    ? "Install or sign in to an agent to start"
                    : noFolder
                      ? "Choose a folder to start"
                      : provider === undefined
                        ? "Pick an agent to start"
                        : askHint
                  : disabled
                    ? (disabledReason ?? "No live session")
                    : running
                      ? joinsTurns ? "Add to this turn…" : "Queue a follow-up…"
                      : waiting === "starting"
                        ? `Ask a follow-up while ${agentName} starts…`
                      : hasHistory || waiting !== undefined
                        ? "Ask a follow-up…"
                        : askHint
              }
              ref={textareaRef}
              rows={1}
              spellCheck={false}
              value={value}
              onValueChange={(text, caret) => {
                setStashIndex(null);
                recall.current = null;
                setValue(text);
                setCaret(caret);
                setAttachmentError(undefined);
                setSendError(undefined);
                dictation.dismissError();
              }}
              onCaretChange={setCaret}
              onStash={stashDraft}
              onPaste={(event) => {
                const intent = pasteIntent(event.clipboardData);
                if (intent.kind === "text") return;
                const blocked = attachmentBlockReason();
                // Where files can't go, whatever text came along still pastes.
                if (blocked !== undefined && event.clipboardData.getData("text/plain").trim()) return;
                event.preventDefault();
                if (blocked !== undefined) failAttachment(blocked);
                else if (intent.kind === "files") void stageDroppedFiles(intent.files);
                else void importPastedPaths(intent.paths);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                // Modified Tab navigates elsewhere. It must never accept a
                // suggestion or strand the user while file matches load.
                if (event.key === "Tab" && (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)) return;
                if (menuOpen && suggestions.length > 0) {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    setSelected((selectedIndex + step + suggestions.length) % suggestions.length);
                    return;
                  }
                  if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
                    event.preventDefault();
                    const suggestion = suggestions[selectedIndex];
                    if (suggestion) pick(suggestion, event.key === "Tab");
                    return;
                  }
                }
                // A mention whose first rows are still loading isn't sent half-typed.
                if (
                  menuOpen
                  && token?.kind === "file"
                  && !filesCurrent
                  && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))
                ) {
                  event.preventDefault();
                  return;
                }
                // A chip goes, and is passed, as one.
                if (!menuOpen && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                  const input = textareaRef.current;
                  const at = input?.selectionStart;
                  if (input && at === input.selectionEnd) {
                    const before = chips.find((range) => range.end === at);
                    const after = chips.find((range) => range.start === at);
                    if (event.key === "Backspace" && before) {
                      event.preventDefault();
                      input.replaceRange(before.start, before.end, "");
                      return;
                    }
                    if (event.key === "Delete" && after) {
                      event.preventDefault();
                      input.replaceRange(after.start, after.end, "");
                      return;
                    }
                    const past = event.key === "ArrowLeft" ? before?.start : event.key === "ArrowRight" ? after?.end : undefined;
                    if (past !== undefined) {
                      event.preventDefault();
                      input.setSelectionRange(past, past);
                      return;
                    }
                  }
                }
                if (menuOpen && event.key === "Escape") {
                  event.preventDefault();
                  setDismissed(tokenKey);
                  return;
                }
                // Paging is the conversation's unless the prompt scrolls itself, and
                // so is Ctrl+Home/End while there's no draft to move through.
                if (onScrollThread !== undefined && !menuOpen && !event.shiftKey && !event.altKey) {
                  const textarea = textareaRef.current;
                  const paging = (event.key === "PageUp" || event.key === "PageDown")
                    && textarea !== null && textarea.scrollHeight <= textarea.clientHeight;
                  const jumping = (event.key === "Home" || event.key === "End")
                    && (event.ctrlKey || event.metaKey)
                    && value === "";
                  if (paging || jumping) {
                    event.preventDefault();
                    onScrollThread(event.key as ThreadKey);
                    return;
                  }
                }
                const dismissable = picking
                  || attachmentError !== undefined
                  || sendError !== undefined
                  || dictation.error !== ""
                  || showImageWarning
                  || showSignInNote;
                if (event.key === "Escape" && dismissable) {
                  event.preventDefault();
                  if (picking) abandonPick();
                  setAttachmentError(undefined);
                  setSendError(undefined);
                  dictation.dismissError();
                  setHiddenImageWarning(imageWarningKey);
                  if (showSignInNote) dismissSignIn();
                  return;
                }
                if (
                  (event.key === "ArrowUp" || event.key === "ArrowDown")
                  && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
                ) {
                  // Up in an empty composer brings back the last prompt, and Up and
                  // Down then walk the history while the caret is on the edge line.
                  const older = event.key === "ArrowUp";
                  const { selectionStart, selectionEnd } = textareaRef.current!;
                  const edge = older
                    ? !value.slice(0, selectionStart).includes("\n")
                    : !value.slice(selectionEnd).includes("\n");
                  const at = recall.current;
                  const trail = withEarlier(history, elsewhere.current?.prompts ?? []);
                  const recalled = at !== null && value === trail[trail.length - 1 - at];
                  if (edge && (recalled || (older && value === ""))) {
                    if (!recalled) {
                      recall.current = null;
                      lookElsewhere();
                    }
                    if (recallPrompt(older ? "older" : "newer")) {
                      event.preventDefault();
                      return;
                    }
                    // The other chats' prompts are on their way: this Up goes on once they're here.
                    const asked = elsewhere.current;
                    if (older && asked !== null && asked.prompts === undefined) {
                      event.preventDefault();
                      const from = recall.current;
                      asked.then = () => {
                        if (valueNow.current === value && recall.current === from) recallPrompt("older");
                      };
                      return;
                    }
                  }
                }
                // Enter goes into the running turn where the agent takes it there, else behind it; Alt+Enter
                // always behind it. Ctrl/Cmd+Enter steers the running turn, and leaves.
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  // While dictating it says "done speaking", so half a message never goes out.
                  if (dictation.active) {
                    if (!event.repeat) dictation.finish();
                    return;
                  }
                  void submit(event.ctrlKey || event.metaKey ? "away" : event.altKey ? "queue" : undefined);
                }
              }}
            />}
      attach={<ItemButton
                kind="trigger"
                aria-label={picking ? "Stop waiting for the file dialog" : "Attach files"}
                className="mode-trigger mode-trigger-icon-only attachment-trigger"
                disabled={!picking && attachmentBlockReason() !== undefined}
                onClick={() => void pickAttachments()}
                title={
                  picking ? "Stop waiting for the file dialog" : attachmentBlockReason() ?? "Attach files"
                }
              >
                {attachmentBusy || picking
                  ? <Loader2 className="spin" size={16} />
                  : <Plus size={16} />}
              </ItemButton>}
      vim={vimMode && <VimMode name={vimLabel ?? "Normal"} />}
      model={(agents !== undefined || modelChangeSupported || effortSupported || provider === "codex") && (
                <ModelMenu
                  compact={compact}
                  disabled={waiting !== undefined || (agents?.handoff === true && submitting)}
                  agents={
                    agents !== undefined
                      ? {
                          ...agents,
                          onPick: (next, choice) => {
                            if (choice === undefined) agents.onPick(next);
                            else agents.onPick(next, choice);
                            backToPrompt();
                          },
                        }
                      : agents
                  }
                  discoveryError={modelDiscoveryError}
                  effort={effort}
                  effortSupported={effortSupported}
                  fastMode={fastMode}
                  model={model}
                  modelChangeSupported={modelChangeSupported}
                  models={models}
                  provider={provider}
                  onEffortChange={onEffortChange}
                  onFastModeChange={onFastModeChange}
                  onModelChange={(next) => {
                    onModelChange(next);
                    backToPrompt();
                  }}
                  hiddenIds={hiddenModels}
                  onRetryModels={onRetryModels}
                />
              )}
      permission={<ModeMenu
                // One that couldn't start may be for want of another permission.
                disabled={waiting !== "failed" && (disabled || waiting !== undefined) && setup === undefined}
                compact={!namesMode}
                mode={mode}
                modes={modes}
                remote={remote}
                unknown={modeUnknown}
                choose={chooseMode}
                provider={provider}
                onModeChange={(next) => {
                  onModeChange(next);
                  backToPrompt();
                }}
              />}
      // A running agent keeps Stop where it is: what is being dictated shows in Queue's place.
      queueButton={running && dictation.active ? dictationButton : running && hasMessage && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Queue message"
                  className="queue-button"
                  disabled={disabled || attachmentBusy || submitting}
                  onClick={() => void submit("queue")}
                  title={joins
                    ? `Queue for after this turn  ${queueKeys}\nAdd to this turn  Enter`
                    : "Queue for after this turn  Enter"}
                >
                  {!compact && "Queue"}
                  {/* The keys: the modifier in the platform's writing, then Enter's sign. */}
                  <span className="queue-keys">{joins && queueKeys.replace(/\+?Enter$/, "")}<CornerDownLeft size={compact ? 14 : 12} /></span>
                </Button>
              )}
      send={running ? (
                <SendButton stop onClick={onInterrupt} />
              ) : dictation.active || (!hasDraft && !submitting) ? dictationButton : (
                <SendButton
                  disabled={disabled || attachmentBusy || submitting || !hasMessage}
                  onClick={() => void submit()}
                  title={`Send  Enter\nSend and go to the next chat  ${shortcutLabel("CmdOrCtrl+Enter")}`}
                />
              )}
    />
    </>
  );
});
