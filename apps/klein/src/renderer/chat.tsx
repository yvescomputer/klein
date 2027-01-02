import {
  memo,
  useCallback, useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type WheelEvent,
} from "react";
import { useWholeItems } from "./bodies.js";
import { ArrowDown, Loader2, RotateCcw, ShieldQuestion, TriangleAlert } from "./icons/index.js";
import type { PermissionMode, ProviderId, ProviderStatus, ReasoningEffort } from "@klein-kit/core";
import { Button, ItemButton } from "./controls.js";
import type {
  Attachment,
  ChatComputerState,
  ConnectionInfo,
  FileLinkAction,
  PromptAnswer,
  PromptInput,
  ReplySummary,
} from "../shared/ipc.js";
import { NO_PROJECT } from "../shared/ipc.js";
import { canDelegate } from "../shared/model-names.js";
import { isPassage } from "../shared/passages.js";
import type { Reference } from "../shared/references.js";
import { awaitingAnswer } from "./attention.js";
import { ReturnLine } from "./ui/thread/return-line.js";
import { blockResult, testFactInline, type TestRun } from "./turn-result.js";
import { listAgents, SHOW_AGENT_EVENT, turnAgentSummary, type AgentEntry, type ShowAgentDetail } from "./agents.js";
import { showAgent, showCall } from "./agent-rows.js";
import { BackgroundDock } from "./ui/thread/dock.js";
import { ChecklistDock } from "./ui/thread/checklist-dock.js";
import type { ChatChecklist, ChecklistStep } from "../shared/checklists.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { Composer, type ComposerAgents, type ThreadKey } from "./composer.js";
import { ComposerPet } from "./pets.js";
import {
  itemReferences,
  referenceItem,
  useComposerContext,
  withContextItem,
  type ComposerContextItem,
} from "./composer-context.js";
import type { PaneSnapshot } from "./closed-tabs.js";
import type { BuiltinCommand } from "./composer-extras.js";
import type { ComputerControl } from "./computer.js";
import { ChangesCard } from "./diff.js";
import { rememberRange, ReplyAnnotator, type QuotedRanges, type SelectedPassage } from "./annotate.js";
import { Collapse } from "./collapse.js";
import {
  Message,
  Notice,
  OpenFileContext,
  ToolImageContext,
  PathBaseContext,
  Plan,
  Reasoning,
  ProjectScopeContext,
  WorkGroup,
} from "./items.js";
import { answerSecrets, showMachines, showRemoteJob } from "./machine-status.js";
import { asksAboutSecrets } from "../shared/worktree-setup.js";
import { lastSeen, workBefore } from "./problems.js";
import { RecoveryContext, type RecoveryAgent } from "./recovery.js";
import { FindBar, type FindTarget } from "./find-bar.js";
import { foundMessage } from "./find.js";
import { RevealBus, RevealContext, revealId, ShowCallContext } from "./find-reveal.js";
import { PaneActiveContext } from "./orb.js";
import {
  currentStep,
  latestWords,
  pluralize,
  deriveTurns,
  drawsWork,
  retryableNotice,
  trailsReply,
  type DerivedTurns,
  type PathBase,
  type TimelineRow,
  type TurnBlock,
} from "./workgroups.js";
import { turnImages, type BoardImage } from "./tool-images.js";
import { RemoteChatContext, turnVisualizations, VizBoard } from "./visualizations.js";
import { VIZ_FOLLOWUP_EVENT } from "./viz-frames.js";
import type { ShownViz } from "../shared/visualizations.js";
import { promptHistory } from "./prompt-history.js";
import { SIDE_EVENT, SideChat, type SideRequest, type SideRequestDetail } from "./side-chat.js";
import { getTimelineMeta } from "./timeline.js";
import { ChatLayout } from "./ui/thread/layout.js";
import { Subagent } from "./ui/thread/subagent.js";
import { isWorkflow } from "./workflows.js";
import { ContextHandoff, Permission, TurnWork } from "./ui/thread/work.js";
import { awaitsAgent } from "./held-prompts.js";
import { connectionLine, handoffBlocker, PROVIDER_LABELS, type AgentChoice, type Tab } from "./state.js";

export interface ChatViewProps {
  composerSuggestions?: boolean;
  vimMode: boolean;
  censorSwearWords?: boolean;
  tab: Tab;
  active: boolean;
  /** The folder the chat runs in, so tool rows can show paths relative to it. */
  cwd?: string | undefined;
  homeDir?: string;
  /** What this chat's connection can run, for the agent list in the model menu. */
  providers: ProviderStatus[] | null;
  /** The server a remote chat runs on; undefined for chats on this computer. */
  connection: ConnectionInfo | undefined;
  /** Choose the agent that will receive the next prompt in this chat. */
  onPickProvider: (tabId: string, provider: ProviderId, choice?: AgentChoice) => void;
  /** Look again for the agents this chat's connection can run. */
  onCheckAgents: (connectionId: string) => void;
  /** The same now, whatever was found last, once an agent was installed or signed into. */
  onRecheckAgents?: (connectionId: string) => Promise<void>;
  /** Dial a remote chat's server again now. */
  onReconnect?: (connectionId: string) => void;
  builtins: readonly BuiltinCommand[];
  onSend: (tabId: string, input: PromptInput, options?: { steer?: boolean; join?: boolean }) => Promise<void>;
  /** A message went out with Ctrl/Cmd+Enter, which leaves for the next chat. */
  onSentAway: (tabId: string) => void;
  onInterrupt: (tabId: string) => void;
  onModeChange: (tabId: string, mode: PermissionMode) => void;
  onModelChange: (tabId: string, model: string) => void;
  onAccountChange: (tabId: string, account: string) => void;
  /** A turn that stopped at a limit goes on with this account. */
  onContinueWith: (tabId: string, account: string) => void;
  onEffortChange: (tabId: string, effort: ReasoningEffort | null) => void;
  onFastModeChange: (tabId: string, enabled: boolean) => void;
  onRespondPermission: (
    tabId: string,
    requestId: string,
    allow: boolean,
    scope: "once" | "session" | "project",
    answers?: Record<string, string[]>,
  ) => void;
  /** Answers a Klein Computer card. */
  onRespondComputer: (tabId: string, promptId: string, answer: PromptAnswer) => void;
  /** This chat's Klein Computer: its agent desktop and state, while it has one. */
  computer?: ChatComputerState | undefined;
  /** Take this chat's agent desktop over in the Computer pane, or pop it out. */
  onComputerControl: (tabId: string, action: ComputerControl) => void;
  onRestart: (tabId: string) => void;
  onRetry: (tabId: string, userItemId?: string) => void;
  /** Ask the agent for its models again after listing them failed. */
  onRetryModels: (tabId: string) => void;
  /** Model ids Settings left out of this agent's menu. */
  hiddenModels?: readonly string[];
  onCancelQueued: (tabId: string, turnId: string) => void;
  /** Keep a queued prompt from starting while it is edited in its row, or let it go. */
  onHoldQueued: (tabId: string, turnId: string, held: boolean) => Promise<boolean>;
  /** Give a queued prompt new words at its place in the queue. */
  onEditQueued: (tabId: string, turnId: string, input: PromptInput) => Promise<boolean>;
  /** A queued prompt left the queue before its edit was saved. */
  onQueuedEditMissed: (tabId: string, text: string, references: readonly Reference[]) => void;
  /** Send a queued prompt now, into the running turn if there is one. */
  onSteerQueued: (tabId: string, turnId: string) => void;
  /** The tab's prefill reached the composer; it shouldn't come back on a remount. */
  onPrefillApplied: (tabId: string) => void;
  /** The search match the chat was opened at has been dealt with; it shouldn't be shown again. */
  onFoundShown?: (tabId: string) => void;
  /** True once it ran, or why it couldn't. */
  onBuiltin: (tabId: string, name: string, args: string) => true | string;
  /** Branch a new chat from the end of the turn this prompt started. */
  onFork: (tabId: string, userItemId: string) => void;
  /** Take a prompt back into a fork made from just before it. */
  onEdit: (tabId: string, userItemId: string, text: string) => void | Promise<void>;
  /** Restore the files to how they were before a turn started. */
  onRestoreTurn: (tabId: string, turnId: string) => void;
  /** Undo the restore a notice reported. */
  onUndoRestore: (tabId: string, noticeId: string) => void;
  /** Keep (or, with undefined, drop) a reply's summary on its timeline item. */
  onReplySummary: (tabId: string, itemId: string, summary: ReplySummary | undefined) => void;
  /** `link` for a file link in a reply, which opens only files inside the chat's folder. */
  /** A file in the editor; with `link`, a reply's file link and what to do with it. */
  onOpenFile: (tabId: string, path: string, link?: FileLinkAction) => void;
  onReview: (tabId: string) => void;
  /** Lets whoever closes the tab read what its pane holds then (or forget the reader, with undefined). */
  onPaneSnapshot?: (tabId: string, read: (() => PaneSnapshot) | undefined) => void;
  /** Open the Run panel, where a worktree's setup command streams. */
  onShowRun: (tabId: string) => void;
  /** Live interactive checklist for this chat, if any. */
  checklist?: ChatChecklist | undefined;
  /** Whether the Checklist side panel is currently open. */
  checklistPanelOpen?: boolean;
  /** Set on coming back to the chat after a while, if there is something to say: when it was last on screen. */
  returnedFrom?: number | undefined;
  onReturnDismiss?: () => void;
  onToggleChecklistStep?: (chatId: string, itemId: string) => void;
  onRunChecklistStep?: (tabId: string, step: ChecklistStep) => void;
  onOpenChecklistPanel?: () => void;
  /**
   * Open a project's settings, where a repository's setup command is
   * allowed; from a setup notice, the chat's worktree runs it once saved.
   */
  onProjectSettings: (projectId: string, notice?: { tabId: string; noticeId: string }) => void;
}

/** How near the end still counts as at it, for picking the follow back up. */
const PIN_SLACK = 8;
/** A chat on screen for less than this has not been read. */
const JUST_SHOWN_MS = 600;
/** Beyond this many turns, far-off-screen settled turns render lightweight height placeholders. */
const VIRTUALIZE_THRESHOLD = 28;
/** Newest turns always kept mounted so bottom-pinned streaming and recent turns never flicker. */
const TAIL_PINNED_TURNS = 10;
/** Viewport vertical overscan (px) for mounting nearby scrolled turns smoothly. */
const OVERSCAN_PX = 1_400;
/** Must match `.turn-block[data-settled="true"]` padding-bottom / negative margin-bottom in styles.css. */
const SETTLED_BOTTOM_OVERLAP_PX = 24;
/** Must match `.thread-inner` gap in styles.css. */
const TURN_GAP_PX = 16;

const estimatedTurnHeights = new WeakMap<TurnBlock, number>();

function estimateWrappedLines(text: string, charsPerLine: number, maxLines: number): number {
  if (text.length === 0) return 0;
  let lines = 0;
  let col = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
      col = 0;
      if (lines >= maxLines) return maxLines;
    } else {
      col += 1;
      if (col >= charsPerLine) {
        lines += 1;
        col = 0;
        if (lines >= maxLines) return maxLines;
      }
    }
  }
  if (col > 0 || lines === 0) lines += 1;
  return Math.min(lines, maxLines);
}

function estimateMarkdownHeight(text: string): number {
  if (text.length === 0) return 28;
  let height = 24;
  let inFence = false;
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    const nl = text.indexOf("\n", pos);
    const end = nl < 0 ? len : nl;
    let start = pos;
    while (start < end && (text.charCodeAt(start) === 32 || text.charCodeAt(start) === 9)) start += 1;
    const trimmedLen = end - start;
    const isFence =
      trimmedLen >= 3 &&
      ((text.charCodeAt(start) === 96 && text.charCodeAt(start + 1) === 96 && text.charCodeAt(start + 2) === 96) ||
        (text.charCodeAt(start) === 126 && text.charCodeAt(start + 1) === 126 && text.charCodeAt(start + 2) === 126));
    if (isFence) {
      if (!inFence) height += 46;
      inFence = !inFence;
    } else if (inFence) {
      height += 17;
    } else if (trimmedLen === 0) {
      height += 8;
    } else {
      const heading = text.charCodeAt(start) === 35;
      const wrapped = Math.max(1, Math.ceil(trimmedLen / 84));
      height += wrapped * 21 + (heading ? 8 : 0);
    }
    pos = nl < 0 ? len : nl + 1;
  }
  return height;
}

/**
 * Estimates a settled turn's vertical layout height from its content so virtualized
 * placeholders closely match real height before the turn is ever mounted.
 */
export function estimateTurnHeight(turn: TurnBlock): number {
  const cached = estimatedTurnHeights.get(turn);
  if (cached !== undefined) return cached;
  let total = 0;
  let children = 0;
  if (turn.user !== null) {
    children += 1;
    const lines = estimateWrappedLines(turn.user.text, 74, 12);
    total += 20 + lines * 20;
    if (turn.user.attachments && turn.user.attachments.length > 0) total += 140;
  }
  if (turn.user !== null && turn.work.length > 0) {
    children += 1;
    total += 32;
  }
  for (let i = 0; i < turn.tail.length; i += 1) {
    const row = turn.tail[i]!;
    children += 1;
    switch (row.kind) {
      case "assistant":
        total += estimateMarkdownHeight(row.text);
        break;
      case "changes":
        total += 52 + Math.min(row.files.length, 6) * 26;
        break;
      case "plan":
        total += 24 + row.steps.length * 24;
        break;
      case "subagent":
        total += 48;
        break;
      default:
        total += 56;
        break;
    }
  }
  if (children > 1) total += (children - 1) * TURN_GAP_PX;
  const estimate = Math.max(80, Math.round(total));
  estimatedTurnHeights.set(turn, estimate);
  return estimate;
}

function turnKeyOf(turn: TurnBlock): string {
  return turn.user?.id ?? turn.work[0]?.id ?? turn.tail[0]?.id ?? "head";
}

function isTurnLaidOut(el: Element): boolean {
  const cv = (el as HTMLElement & { checkVisibility?: (opts?: { contentVisibilityAuto?: boolean }) => boolean })
    .checkVisibility;
  return typeof cv !== "function" || cv.call(el, { contentVisibilityAuto: true });
}

function turnContainsId(turn: TurnBlock, targetId: string): boolean {
  if (turn.user?.id === targetId) return true;
  for (const row of turn.work) {
    if (row.id === targetId) return true;
    if (row.kind === "group") {
      for (const entry of row.entries) if (entry.id === targetId) return true;
    }
  }
  for (const row of turn.tail) {
    if (row.id === targetId) return true;
    if (row.kind === "group") {
      for (const entry of row.entries) if (entry.id === targetId) return true;
    }
  }
  return false;
}

function turnHasOpenPermission(turn: TurnBlock): boolean {
  for (const row of turn.work) if (row.kind === "permission" && row.resolved === undefined) return true;
  for (const row of turn.tail) if (row.kind === "permission" && row.resolved === undefined) return true;
  return false;
}

/** Keys that scroll the thread up, away from the newest output. */
const SCROLL_UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

/** Whether a wheel turned up over `target` scrolls a box inside the thread rather than the thread. */
function scrollsInside(target: EventTarget, thread: HTMLElement): boolean {
  for (let node = target as HTMLElement | null; node !== null && node !== thread; node = node.parentElement) {
    if (node.scrollTop > 0 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return true;
  }
  return false;
}

/**
 * One tab's conversation. Every open tab stays mounted so switching keeps
 * scroll position, streaming text, and composer drafts intact; only the active
 * one is displayed. Hidden tabs skip reconciliation while inactive so
 * background streaming agents do zero DOM/Markdown work until selected.
 */
export const ChatView = memo(
  function ChatView(props: ChatViewProps) {
    return (
      <PaneActiveContext.Provider value={props.active}>
        <ChatPane {...props} />
      </PaneActiveContext.Provider>
    );
  },
  (prev, next) => {
    if (!prev.active && !next.active) return true;
    const keys = Object.keys(next) as (keyof ChatViewProps)[];
    if (keys.length !== Object.keys(prev).length) return false;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return true;
  },
);

function ChatPane({
  composerSuggestions,
  vimMode,
  censorSwearWords = false,
  tab,
  active,
  cwd,
  homeDir,
  builtins,
  providers,
  connection,
  onPickProvider,
  onCheckAgents,
  onRecheckAgents,
  onReconnect,
  onSend,
  onSentAway,
  onInterrupt,
  onModeChange,
  onModelChange,
  onAccountChange,
  onContinueWith,
  onEffortChange,
  onFastModeChange,
  onRespondPermission,
  onRespondComputer,
  computer,
  onComputerControl,
  onRestart,
  onRetry,
  onRetryModels,
  hiddenModels = [],
  onCancelQueued,
  onHoldQueued,
  onEditQueued,
  onQueuedEditMissed,
  onSteerQueued,
  onPrefillApplied,
  onFoundShown,
  onBuiltin,
  onFork,
  onEdit,
  onRestoreTurn,
  onUndoRestore,
  onReplySummary,
  onOpenFile,
  onReview,
  onPaneSnapshot,
  onShowRun,
  checklist,
  checklistPanelOpen = false,
  returnedFrom,
  onReturnDismiss,
  onToggleChecklistStep,
  onRunChecklistStep,
  onOpenChecklistPanel,
  onProjectSettings,
}: ChatViewProps) {
  const chatRef = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const [inner, setInner] = useState<HTMLDivElement | null>(null);
  // Following the newest output. Only the reader turns it off, by scrolling
  // up; reaching the end again, sending, or the jump button turn it back on.
  // A reopened chat goes back to where it was being read, once its history is there to scroll.
  const reopenScroll = useRef(tab.reopened?.scroll);
  const pinnedToBottom = useRef(tab.reopened?.scroll?.pinned ?? true);
  const [following, setFollowing] = useState(pinnedToBottom.current);
  // A press in the thread (selecting text, dragging its scrollbar) holds the
  // view still, so the text doesn't slide out from under the pointer.
  const held = useRef(false);
  // Find is bringing a match out. A scroll to the end from just before can
  // still report in, and must not read as the reader going back there.
  const finding = useRef(false);
  // A finger on the thread, whose scrolling is the reader's own.
  const touching = useRef(false);
  const scrollTop = useRef(reopenScroll.current?.top ?? 0);
  const lastScrollTop = useRef(0);
  const [composerHeight, setComposerHeight] = useState(90);
  const [focusRequest, setFocusRequest] = useState(0);
  // Find in chat's line to the folds a match sits behind.
  const [revealBus] = useState(() => new RevealBus());
  // The draft is the chat's, not the composer's: an ended or reconnecting
  // session swaps the composer for its bar, and the draft waits for it. A ref,
  // so typing re-renders the composer alone, not the whole thread.
  const draft = useRef(tab.reopened?.draft ?? "");
  const composerContext = useComposerContext(() =>
    tab.reopened?.context ?? (tab.reopened?.references ?? []).reduce<ComposerContextItem[]>(
      (items, reference) => withContextItem(items, referenceItem(reference)),
      [],
    ));
  const staged = useRef<Attachment[]>([]);
  staged.current = composerContext.items.flatMap((item) => (item.kind === "attachment" ? [item.attachment] : []));
  const chatIdRef = useRef(tab.chatId);
  chatIdRef.current = tab.chatId;
  // Files attached but never sent go with the tab.
  useEffect(
    () => () => {
      for (const attachment of staged.current) {
        void window.klein.discardAttachment(chatIdRef.current ?? "", attachment).catch(() => undefined);
      }
    },
    [],
  );
  const blockedReason = handoffBlocker(tab);
  const handingOff = tab.handoff !== undefined;
  const agents = useMemo(
    (): ComposerAgents => ({
      providers,
      handoff: true,
      ...(blockedReason ? { blockedReason } : {}),
      onPick: (provider, choice) => onPickProvider(tab.id, provider, choice),
      ...(tab.local && !handingOff ? { account: tab.account, onAccount: (account: string) => onAccountChange(tab.id, account) } : {}),
      connectionId: tab.connectionId,
      projectId: tab.projectId,
      onOpen: () => onCheckAgents(tab.connectionId),
      ...(onRecheckAgents !== undefined ? { onRecheck: () => onRecheckAgents(tab.connectionId) } : {}),
      machine: connection?.label,
      offline: connection !== undefined && connection.status !== "connected",
    }),
    [blockedReason, connection?.label, connection?.status, handingOff, onAccountChange, onCheckAgents, onPickProvider, onRecheckAgents, providers, tab.account, tab.connectionId, tab.id, tab.local, tab.projectId],
  );
  // For the failure at the end of the thread, which is the current agent's, whatever is chosen next.
  const recovering = useMemo((): RecoveryAgent | undefined => tab.provider === undefined ? undefined : {
    provider: tab.provider,
    status: providers?.find((status) => status.provider === tab.provider),
    machine: connection?.label,
    model: tab.model,
    limits: tab.limits,
    canChooseModel: blockedReason === undefined,
    next: tab.handoff?.provider,
    onRecheck: agents.onRecheck,
    ...(tab.local ? { account: tab.account, onContinueWith: (account: string) => onContinueWith(tab.id, account) } : {}),
  }, [agents.onRecheck, blockedReason, connection?.label, providers, onContinueWith, tab.account, tab.handoff?.provider, tab.id, tab.limits, tab.local, tab.model, tab.provider]);
  // O(1) cached timeline metadata propagated across streaming deltas: prompt
  // history, open permission, restorable checkpoints, and subagent presence.
  const meta = getTimelineMeta(tab.items);
  const history = promptHistory(tab.items);

  const [viewport, setViewport] = useState<{ top: number; height: number }>({ top: 0, height: 900 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const syncViewportFromThread = useCallback(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const top = thread.scrollTop;
    const height = thread.clientHeight || 900;
    if (viewportRef.current.top !== top || viewportRef.current.height !== height) {
      viewportRef.current = { top, height };
      setViewport({ top, height });
    }
  }, []);

  const pin = useCallback((value: boolean) => {
    pinnedToBottom.current = value;
    setFollowing(value);
    if (!value) syncViewportFromThread();
  }, [syncViewportFromThread]);

  const follow = useCallback(() => {
    const thread = threadRef.current;
    if (thread && pinnedToBottom.current && !held.current) thread.scrollTop = thread.scrollHeight;
  }, []);

  // Letting go catches up on whatever arrived during the press. A context
  // menu or a drag can swallow the pointerup, so they let go too.
  useEffect(() => {
    const release = () => {
      if (!held.current) return;
      held.current = false;
      follow();
    };
    const events = ["pointerup", "pointercancel", "blur", "contextmenu", "dragend"] as const;
    for (const name of events) window.addEventListener(name, release);
    return () => {
      for (const name of events) window.removeEventListener(name, release);
    };
  }, [follow]);

  // Keyboard scrolling lets go on the key itself, like the wheel. Focus is
  // usually on the page rather than the thread after clicking its text, so
  // this listens on the window and skips keys meant for a field.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const thread = threadRef.current;
      if (!thread || event.defaultPrevented || thread.scrollTop <= 0) return;
      const up = SCROLL_UP_KEYS.has(event.key) || (event.key === " " && event.shiftKey);
      const target = event.target as Node;
      if (up && (target === document.body || thread.contains(target))) pin(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, pin]);

  // Hidden panes have no layout, so the last scrollTop seen on screen is kept
  // and reapplied (or re-pinned to the bottom) when the tab comes back. By the
  // time this runs on the way out the pane is already hidden: reading it there
  // would lay the whole hidden chat out again on every switch.
  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    if (active) {
      thread.scrollTop = pinnedToBottom.current ? thread.scrollHeight : scrollTop.current;
      lastScrollTop.current = thread.scrollTop;
      // The turns are laid out in steps from here, and scroll anchoring can take the text along from one
      // to the next. An observer is told once they are, before anything is painted.
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        if (!pinnedToBottom.current) thread.scrollTop = scrollTop.current;
      });
      observer.observe(thread);
      return () => observer.disconnect();
    }
    scrollTop.current = lastScrollTop.current;
    return;
  }, [active]);

  // Until its history is long enough to get back there, a reopened chat sits as far down as it can.
  useLayoutEffect(() => {
    const target = reopenScroll.current;
    const thread = threadRef.current;
    if (target === undefined || !thread || !active || tab.items.length === 0) return;
    if (target.pinned) {
      reopenScroll.current = undefined;
      return;
    }
    const end = thread.scrollHeight - thread.clientHeight;
    thread.scrollTop = Math.min(target.top, end);
    lastScrollTop.current = thread.scrollTop;
    if (end >= target.top || tab.status === "live") reopenScroll.current = undefined;
  }, [active, tab.items, tab.status]);

  // What closing the tab leaves to come back to: read as it closes, from the
  // refs, so typing and scrolling never re-render for it.
  const activeNow = useRef(active);
  activeNow.current = active;
  const contextNow = useRef(composerContext.items);
  contextNow.current = composerContext.items;
  const snapshot = useCallback((): PaneSnapshot => {
    const thread = threadRef.current;
    const scroll =
      reopenScroll.current
      ?? { top: activeNow.current && thread ? thread.scrollTop : scrollTop.current, pinned: pinnedToBottom.current };
    return {
      draft: draft.current,
      references: itemReferences(contextNow.current),
      context: contextNow.current,
      scroll,
    };
  }, []);
  useEffect(() => {
    if (onPaneSnapshot === undefined) return;
    onPaneSnapshot(tab.id, snapshot);
    return () => onPaneSnapshot(tab.id, undefined);
  }, [onPaneSnapshot, snapshot, tab.id]);

  // Opened from a search result: find in chat shows its match, once the history is there to look in.
  const { found } = tab;
  const foundId = useMemo(
    () => (active && found !== undefined ? foundMessage(tab.items, found) : undefined),
    [active, found, tab.items],
  );
  const findTarget = useMemo(
    (): FindTarget | undefined =>
      found !== undefined && foundId !== undefined ? { query: found.query, segment: foundId } : undefined,
    [found, foundId],
  );
  const foundDone = useCallback(() => {
    if (found !== undefined) onFoundShown?.(tab.id);
  }, [found, onFoundShown, tab.id]);
  // Until the session is up its history can still be replaced, as a server's is,
  // which draws every row anew: the match is shown again then, unless the reader has moved on.
  const settling = tab.status === "cold" || tab.status === "starting";
  useEffect(() => {
    if (active && !settling) foundDone();
  }, [active, foundDone, settling]);

  const agent = tab.provider !== undefined ? PROVIDER_LABELS[tab.provider] : undefined;
  // Keep the submitting composer mounted throughout a handoff, including on failure.
  const waking = (tab.status === "starting" && !tab.handoff) || tab.status === "cold";
  const failed = tab.status === "error";
  const hasHistory = tab.items.length > 0;
  // A stored chat without an agent yet keeps its conversation and its
  // composer, from its first frame and before its history has loaded: the
  // composer mounts once and goes live in place, with what was typed meanwhile.
  const stored = (tab.chatId !== undefined || hasHistory) && awaitsAgent(tab);
  // The composer floats over the thread, which keeps room for it; an ended
  // chat's bar sits below the thread instead and needs none.
  const composerMounted = stored || !tab.ended;

  useEffect(() => {
    if (active) follow();
  }, [tab.items, active, composerHeight, composerMounted, follow]);

  // Anything that resizes the thread or its content keeps a pinned thread on
  // the bottom: window and pane resizes, rows easing open or shut, and late
  // layout after a cold chat wakes.
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread || !active) return;
    const observer = new ResizeObserver(follow);
    observer.observe(thread);
    if (inner !== null) observer.observe(inner);
    return () => observer.disconnect();
  }, [active, inner, follow]);

  // The newest open approval answers to Ctrl+Enter (allow once) and
  // Ctrl+Shift+Enter (allow for this chat) from anywhere in the chat, the
  // composer included. A question needs its answer, so it has no chord, and a
  // card left over from a stopped turn has nobody waiting on it.
  const pending = meta.pendingPermission;
  const chorded =
    tab.running && pending !== undefined && pending.computer === undefined && pending.request.kind !== "question" && pending.responding !== true
      ? pending
      : undefined;
  const shownAt = useRef(0);
  useLayoutEffect(() => {
    if (active) shownAt.current = performance.now();
  }, [active]);
  useEffect(() => {
    if (!active || chorded === undefined) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
      // Only from this chat or an unfocused page: dialogs, the palette and the
      // review panel's commit box keep their own Ctrl+Enter. A held chord
      // must not run on into the next card.
      const target = event.target;
      if (event.repeat || !(target instanceof Element)) return;
      const inChat = chatRef.current?.contains(target) === true && target.closest(".overlay, [role=dialog]") === null;
      if (target !== document.body && !inChat) return;
      // Focus on an older card, a question or a handoff never approves a different request.
      const card = target.closest<HTMLElement>(".permission");
      if (card && card.dataset.requestId !== chorded.request.id) return;
      const session = event.shiftKey && chorded.request.requiresUserInteraction !== true;
      if (event.shiftKey && !session) return;
      // Capture phase: ahead of the composer, whose Enter would send instead.
      event.preventDefault();
      event.stopPropagation();
      // The same chord sends a message and comes here: pressed twice, it must
      // not allow a request nobody has read.
      if (performance.now() - shownAt.current < JUST_SHOWN_MS) return;
      onRespondPermission(tab.id, chorded.request.id, true, session ? "session" : "once");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, chorded, onRespondPermission, tab.id]);

  // A new request while the user is reading further up: bring it into view
  // without moving focus out of the composer.
  const pendingId = pending?.id;
  useEffect(() => {
    const thread = threadRef.current;
    // A chat opened at a match stays there; the jump button says what waits below.
    if (!thread || !active || pendingId === undefined || pinnedToBottom.current || findTarget !== undefined) return;
    const cards = thread.querySelectorAll(".permission");
    cards[cards.length - 1]?.scrollIntoView({ block: "nearest" });
  }, [active, pendingId]);

  const [findOpen, setFindOpen] = useState(false);
  // Find in chat searches what the folded rows leave out, too.
  const { items, ready: findReady } = useWholeItems(tab.items, findOpen);
  // Incrementally derive grouped rows and turns, preserving unchanged prefix TurnBlock
  // object identities so settled turns never re-render during streaming.
  const derivedRef = useRef<DerivedTurns | null>(null);
  const derived = useMemo(() => {
    const next = deriveTurns(derivedRef.current, items, tab.running);
    derivedRef.current = next;
    return next;
  }, [items, tab.running]);
  const { rows, turns, settledTurns } = derived;
  const activeTurn = turns.length > 0 ? turns[turns.length - 1] : undefined;
  const reply = activeTurn?.tail[0];
  const followUp = useMemo(() => {
    if (!composerSuggestions || !tab.completedTurnId || activeTurn?.origin?.turnId !== tab.completedTurnId
      || !activeTurn.user || activeTurn.user.from || reply?.kind !== "assistant" || reply.streaming
      || !activeTurn.user.text.trim() || !reply.text.trim()) return undefined;
    return { id: reply.id, prompt: activeTurn.user.text, reply: reply.text };
  }, [composerSuggestions, tab.completedTurnId, activeTurn, reply]);
  const lastRow = rows[rows.length - 1];
  const retryable = useMemo(() => retryableNotice(rows), [rows]);
  const awaiting = pending !== undefined;

  // Virtualization state for long conversations: one shared ResizeObserver measures
  // mounted turns without creating per-turn observers or forcing getBoundingClientRect().
  const turnHeightsRef = useRef(new Map<string, number>());
  const turnObserverRef = useRef<ResizeObserver | null>(null);
  const turnElementKeysRef = useRef(new WeakMap<Element, string>());
  const scrollRafRef = useRef<number | undefined>(undefined);
  const [revealedKeys, setRevealedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const virtualize =
    turns.length > VIRTUALIZE_THRESHOLD || (turns.length > TAIL_PINNED_TURNS && tab.items.length > 150);

  const observeTurnElement = useCallback((key: string, el: HTMLElement | null, prevEl: HTMLElement | null) => {
    const observer = turnObserverRef.current;
    if (prevEl !== null && prevEl !== el && observer !== null) {
      observer.unobserve(prevEl);
      turnElementKeysRef.current.delete(prevEl);
    }
    if (el === null) return;
    if (turnObserverRef.current === null) {
      turnObserverRef.current = new ResizeObserver((entries) => {
        const heights = turnHeightsRef.current;
        const keys = turnElementKeysRef.current;
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i]!;
          const turnKey = keys.get(entry.target);
          if (turnKey === undefined || !isTurnLaidOut(entry.target)) continue;
          const borderHeight = entry.borderBoxSize?.[0]?.blockSize;
          const settled = entry.target instanceof HTMLElement && entry.target.dataset["settled"] === "true";
          const h =
            borderHeight !== undefined && borderHeight > 0
              ? settled
                ? Math.max(1, borderHeight - SETTLED_BOTTOM_OVERLAP_PX)
                : borderHeight
              : entry.contentRect.height;
          if (h > 0) heights.set(turnKey, h);
        }
      });
    }
    turnElementKeysRef.current.set(el, key);
    turnObserverRef.current.observe(el);
  }, []);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== undefined) cancelAnimationFrame(scrollRafRef.current);
      turnObserverRef.current?.disconnect();
      turnObserverRef.current = null;
    },
    [],
  );

  // When FindBar or showAgent targets a segment inside a virtualized turn, mount that turn immediately.
  const turnsForRevealRef = useRef(turns);
  turnsForRevealRef.current = turns;
  useEffect(() => {
    return revealBus.onReveal((request) => {
      const currentTurns = turnsForRevealRef.current;
      if (currentTurns.length <= TAIL_PINNED_TURNS) return;
      const baseId = request.segment.split(":")[0]!;
      let targetKey: string | undefined;
      for (const turn of currentTurns) {
        if (turnContainsId(turn, baseId) || (turn.user !== null && request.chain.includes(revealId.turn(turn.user.id)))) {
          targetKey = turnKeyOf(turn);
          break;
        }
      }
      if (targetKey === undefined) return;
      setRevealedKeys((prev) => {
        if (prev.has(targetKey)) return prev;
        const next = new Set(prev);
        next.add(targetKey);
        return next;
      });
    });
  }, [revealBus]);
  // The unanswered approval below what the reader can see, if there is one.
  const [approvalBelow, setApprovalBelow] = useState(false);
  const pendingBelow = useCallback((): HTMLElement | undefined => {
    const thread = threadRef.current;
    if (!thread) return undefined;
    const fold = thread.getBoundingClientRect().bottom - (composerMounted ? composerHeight : 0);
    for (const actions of thread.querySelectorAll<HTMLElement>(".permission-actions")) {
      if (actions.getBoundingClientRect().top > fold) return actions.closest<HTMLElement>(".permission") ?? actions;
    }
    return undefined;
  }, [composerHeight, composerMounted]);
  const checkApproval = useCallback(() => {
    setApprovalBelow(awaiting && pendingBelow() !== undefined);
  }, [awaiting, pendingBelow]);
  useEffect(() => {
    if (active && !following) checkApproval();
  }, [active, following, tab.items, checkApproval]);

  let lastReply: TimelineRow | undefined;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row === undefined || trailsReply(row)) continue;
    if (row.kind === "assistant") lastReply = row;
    break;
  }

  const send = useCallback(
    (input: PromptInput, options?: { steer?: boolean; join?: boolean }) => {
      pin(true);
      return onSend(tab.id, input, options);
    },
    [onSend, pin, tab.id],
  );
  const sentAway = useCallback(() => onSentAway(tab.id), [onSentAway, tab.id]);

  // Replies and passages the message quotes: held is what undo can still bring back.
  const heldQuotes = useMemo(
    () => composerContext.items.flatMap((item) => (item.kind === "message-reference" ? [item.text] : [])),
    [composerContext.items],
  );
  const [quoted, setQuoted] = useState<readonly string[]>([]);
  const [quotedRanges] = useState<QuotedRanges>(() => new Map());
  const quotePassage = useRef<((passage: SelectedPassage) => void) | null>(null);
  const addPassage = useCallback((passage: SelectedPassage) => quotePassage.current?.(passage), []);
  // Asked for when a prompt is recalled, so a streaming reply doesn't render the composer.
  const itemsNow = useRef(tab.items);
  itemsNow.current = tab.items;
  const sentPassages = useCallback(
    () => itemsNow.current.flatMap((item) =>
      item.kind === "user" || item.kind === "steer" ? (item.references ?? []).filter(isPassage) : []),
    [],
  );

  const reference = useCallback(
    (text: string, from?: Element) => {
      const said = from?.closest(".message-row")?.querySelector(".msg-assistant, .msg-user");
      if (said) {
        const range = document.createRange();
        range.selectNodeContents(said);
        rememberRange(quotedRanges, text.trim(), range);
      }
      composerContext.addItem({ kind: "message-reference", text });
      pin(true);
      setFocusRequest((current) => current + 1);
    },
    [composerContext.addItem, pin, quotedRanges],
  );

  // A visualization's follow-up question goes to the message box, for the user to send.
  useEffect(() => {
    const thread = threadRef.current;
    if (thread === null) return;
    const ask = (event: Event) => reference((event as CustomEvent<{ prompt: string }>).detail.prompt);
    thread.addEventListener(VIZ_FOLLOWUP_EVENT, ask);
    return () => thread.removeEventListener(VIZ_FOLLOWUP_EVENT, ask);
  }, [reference]);

  // The side chat over this chat (/side), while it's open; each open starts a new one.
  const [side, setSide] = useState<{ key: number; request: SideRequest } | null>(null);
  useEffect(() => {
    const open = (event: Event) => {
      const { tabId, question } = (event as CustomEvent<SideRequestDetail>).detail;
      if (tabId !== tab.id) return;
      const request = { question, nonce: Date.now() + Math.random() };
      setSide((current) => ({ key: current?.key ?? request.nonce, request }));
    };
    window.addEventListener(SIDE_EVENT, open);
    return () => window.removeEventListener(SIDE_EVENT, open);
  }, [tab.id]);
  const closeSide = useCallback(() => {
    setSide(null);
    setFocusRequest((current) => current + 1);
  }, []);

  // To the end, following again; or, when an approval waits short of the
  // end, to that approval, so it isn't scrolled straight past.
  const jumpToLatest = useCallback(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    const approval = pendingBelow();
    const end = thread.scrollHeight - thread.clientHeight;
    if (approval !== undefined) {
      if (document.activeElement?.classList.contains("jump-latest")) {
        approval.querySelector<HTMLElement>('button:not(:disabled, [tabindex="-1"]), input:not(:disabled)')?.focus({ preventScroll: true });
      }
      const top =
        thread.scrollTop + approval.getBoundingClientRect().top - thread.getBoundingClientRect().top - thread.clientHeight / 4;
      if (top < end - PIN_SLACK) {
        thread.scrollTo({ top, behavior });
        return;
      }
    }
    pin(true);
    thread.scrollTo({ top: thread.scrollHeight, behavior });
    // The button goes away once following; keyboard focus lands in the
    // composer rather than dropping to the page.
    if (document.activeElement?.classList.contains("jump-latest")) setFocusRequest((current) => current + 1);
  }, [pendingBelow, pin]);

  // Handlers bound to this tab once, so memoized rows and the composer keep
  // the same props while the conversation streams around them.
  const retry = useCallback((userItemId?: string) => onRetry(tab.id, userItemId), [onRetry, tab.id]);
  const respond = useCallback(
    (requestId: string, allow: boolean, scope: "once" | "session" | "project", answers?: Record<string, string[]>) =>
      onRespondPermission(tab.id, requestId, allow, scope, answers),
    [onRespondPermission, tab.id],
  );
  const restoreTurn = useCallback((turnId: string) => onRestoreTurn(tab.id, turnId), [onRestoreTurn, tab.id]);
  const edit = useCallback(
    (userItemId: string, text: string) => onEdit(tab.id, userItemId, text),
    [onEdit, tab.id],
  );
  const review = useCallback(() => onReview(tab.id), [onReview, tab.id]);
  const leaveEnd = useCallback(() => pin(false), [pin]);
  const openFile = useCallback((path: string) => onOpenFile(tab.id, path), [onOpenFile, tab.id]);
  const openLink = useCallback(
    (path: string, action: FileLinkAction = "open") => onOpenFile(tab.id, path, action),
    [onOpenFile, tab.id],
  );
  const interrupt = useCallback(() => onInterrupt(tab.id), [onInterrupt, tab.id]);
  const changeMode = useCallback((mode: PermissionMode) => onModeChange(tab.id, mode), [onModeChange, tab.id]);
  const changeModel = useCallback((model: string) => onModelChange(tab.id, model), [onModelChange, tab.id]);
  const changeEffort = useCallback(
    (effort: ReasoningEffort | null) => onEffortChange(tab.id, effort),
    [onEffortChange, tab.id],
  );
  const changeFastMode = useCallback(
    (enabled: boolean) => onFastModeChange(tab.id, enabled),
    [onFastModeChange, tab.id],
  );
  const cancelQueued = useCallback((turnId: string) => onCancelQueued(tab.id, turnId), [onCancelQueued, tab.id]);
  const builtin = useCallback((name: string, args: string) => onBuiltin(tab.id, name, args), [onBuiltin, tab.id]);
  const holdQueued = useCallback((turnId: string, held: boolean) => onHoldQueued(tab.id, turnId, held), [onHoldQueued, tab.id]);
  const editQueued = useCallback((turnId: string, input: PromptInput) => onEditQueued(tab.id, turnId, input), [onEditQueued, tab.id]);
  const queuedEditMissed = useCallback(
    (text: string, references: readonly Reference[]) => onQueuedEditMissed(tab.id, text, references),
    [onQueuedEditMissed, tab.id],
  );
  const steerQueued = useCallback((turnId: string) => onSteerQueued(tab.id, turnId), [onSteerQueued, tab.id]);
  const prefillApplied = useCallback(() => onPrefillApplied(tab.id), [onPrefillApplied, tab.id]);
  const retryModels = useCallback(() => onRetryModels(tab.id), [onRetryModels, tab.id]);
  const draftChange = useCallback((text: string) => {
    draft.current = text;
  }, []);
  const forks = useMemo(() => new Map<string, () => void>(), [onFork, tab.id]);
  const forkFrom = useCallback(
    (userItemId: string) => {
      let fork = forks.get(userItemId);
      if (fork === undefined) {
        fork = () => onFork(tab.id, userItemId);
        forks.set(userItemId, fork);
      }
      return fork;
    },
    [forks, onFork, tab.id],
  );
  const summaries = useMemo(
    () => new Map<string, (summary: ReplySummary | undefined) => void>(),
    [onReplySummary, tab.id],
  );
  const summaryFor = useCallback(
    (itemId: string) => {
      let handler = summaries.get(itemId);
      if (handler === undefined) {
        handler = (summary: ReplySummary | undefined) => onReplySummary(tab.id, itemId, summary);
        summaries.set(itemId, handler);
      }
      return handler;
    },
    [onReplySummary, summaries, tab.id],
  );
  const respondComputer = useCallback(
    (promptId: string, answer: PromptAnswer) => onRespondComputer(tab.id, promptId, answer),
    [onRespondComputer, tab.id],
  );
  const computerTakeOver = useCallback(() => onComputerControl(tab.id, "take-over"), [onComputerControl, tab.id]);
  const computerPopOut = useCallback(() => onComputerControl(tab.id, "pop-out"), [onComputerControl, tab.id]);
  const computerShowTab = useCallback(
    (agentTab: number) => {
      if (tab.chatId !== undefined) void window.klein.showComputerTab(tab.chatId, agentTab).catch(() => undefined);
    },
    [tab.chatId],
  );
  // Same images, same list: the reply under them is memoized.
  const boards = useRef(new Map<string, readonly BoardImage[]>());
  const boardImages = useCallback((replyId: string, work: TimelineRow[]): readonly BoardImage[] => {
    const images = turnImages(work);
    const kept = boards.current.get(replyId);
    if (kept !== undefined && kept.length === images.length && kept.every((image, i) => image.id === images[i]?.id)) {
      return kept;
    }
    boards.current.set(replyId, images);
    return images;
  }, []);
  const vizBoards = useRef(new Map<string, readonly ShownViz[]>());
  const boardVisualizations = useCallback((replyId: string, work: TimelineRow[]): readonly ShownViz[] => {
    // A site's card acts on the sites of this computer.
    const shown = turnVisualizations(work).filter((viz) => tab.local || viz.site === undefined);
    const kept = vizBoards.current.get(replyId);
    if (kept !== undefined && kept.length === shown.length && kept.every((viz, i) => viz.id === shown[i]?.id)) return kept;
    vizBoards.current.set(replyId, shown);
    return shown;
  }, [tab.local]);
  const fileTarget = useMemo(
    () => (tab.local ? { projectId: tab.projectId, ...(tab.chatId !== undefined ? { chatId: tab.chatId } : {}) } : null),
    [tab.local, tab.projectId, tab.chatId],
  );

  /** Set for a chat that runs on a paired computer: what it shows is fetched from there. */
  const remoteChatId = tab.local ? undefined : tab.chatId;
  const remoteTarget = useMemo(
    () => (remoteChatId !== undefined ? { projectId: tab.projectId, chatId: remoteChatId } : null),
    [remoteChatId, tab.projectId],
  );
  const readImage = useMemo(() => {
    const target = fileTarget ?? remoteTarget;
    return target !== null ? (path: string) => window.klein.readToolImage(target, path) : undefined;
  }, [fileTarget, remoteTarget]);

  const live = tab.status === "live" && !tab.ended;
  const selection = tab.handoff ?? tab;

  const holdForFind = useCallback(() => {
    // Nor does a reopened chat go on to where it was last read.
    reopenScroll.current = undefined;
    finding.current = true;
    pin(false);
  }, [pin]);
  // The details panel's agent rows and background dock jump straight to their card here.
  const showAgentEntry = useCallback(
    (entry: AgentEntry) => {
      const thread = threadRef.current;
      if (thread === null) return;
      pin(false);
      showAgent(thread, revealBus, entry);
    },
    [pin, revealBus],
  );
  const showCallRow = useCallback(
    (chain: readonly string[], id: string) => {
      const thread = threadRef.current;
      if (thread === null) return;
      pin(false);
      showCall(thread, revealBus, chain, id);
    },
    [pin, revealBus],
  );
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  useEffect(() => {
    if (!active) return undefined;
    const onShow = (event: Event) => {
      const { tabId, agentId } = (event as CustomEvent<ShowAgentDetail>).detail;
      const entry = listAgents(turnsRef.current).find((candidate) => candidate.item.id === agentId);
      if (tabId !== tab.id || entry === undefined) return;
      showAgentEntry(entry);
    };
    window.addEventListener(SHOW_AGENT_EVENT, onShow);
    return () => window.removeEventListener(SHOW_AGENT_EVENT, onShow);
  }, [active, showAgentEntry, tab.id]);
  // Keep a stable reference to turns for BackgroundDock so text streaming in a turn
  // with no subagent changes does not rebuild composerBanner or re-render memo(Composer).
  // Fast-path O(1) both when there are no subagents and when top-level streaming leaves
  // `meta.subagentVersion` unchanged (even in 300-turn chats with historical subagents).
  const prevAgentTurnsRef = useRef<{ turns: TurnBlock[]; agents: AgentEntry[]; version: number }>({
    turns: [],
    agents: [],
    version: -1,
  });
  const agentTurns = useMemo(() => {
    if (!meta.hasSubagents) {
      if (prevAgentTurnsRef.current.agents.length === 0) return prevAgentTurnsRef.current.turns;
      prevAgentTurnsRef.current = { turns: [], agents: [], version: meta.subagentVersion };
      return prevAgentTurnsRef.current.turns;
    }
    const prev = prevAgentTurnsRef.current;
    if (prev.version === meta.subagentVersion) return prev.turns;
    const nextAgents = listAgents(turns);
    if (
      prev.agents.length === nextAgents.length &&
      prev.agents.every((entry, i) => entry.item === nextAgents[i]?.item && entry.parent === nextAgents[i]?.parent)
    ) {
      prev.version = meta.subagentVersion;
      return prev.turns;
    }
    prevAgentTurnsRef.current = { turns, agents: nextAgents, version: meta.subagentVersion };
    return turns;
  }, [meta.hasSubagents, meta.subagentVersion, turns]);
  const hasSubagents = meta.hasSubagents && prevAgentTurnsRef.current.agents.length > 0;
  const hasChecklist = checklist !== undefined && checklist.items.length > 0;
  const openChecklistFile = useCallback(
    (path: string) => onOpenFile(tab.id, path),
    [onOpenFile, tab.id],
  );
  const composerBanner = useMemo(() => {
    if (!hasSubagents && !hasChecklist && !tab.handoff) return undefined;
    return (
      <>
        {hasChecklist && tab.chatId !== undefined && (
          <ChecklistDock
            checklist={checklist}
            panelOpen={checklistPanelOpen}
            running={tab.running}
            onOpenFile={tab.local ? openChecklistFile : undefined}
            onOpenPanel={() => onOpenChecklistPanel?.()}
            onRunStep={(step) => onRunChecklistStep?.(tab.id, step)}
            onToggleStep={(itemId) => onToggleChecklistStep?.(tab.chatId!, itemId)}
          />
        )}
        {hasSubagents && <BackgroundDock turns={agentTurns} turnRunning={tab.running} onShowAgent={showAgentEntry} />}
        {tab.handoff && tab.provider && (
          <ContextHandoff
            from={tab.provider}
            to={tab.handoff.provider}
            pending
            {...(live ? { onCancel: () => onPickProvider(tab.id, tab.provider!) } : {})}
          />
        )}
      </>
    );
  }, [
    agentTurns,
    checklist,
    checklistPanelOpen,
    hasChecklist,
    hasSubagents,
    onOpenChecklistPanel,
    onRunChecklistStep,
    onToggleChecklistStep,
    openChecklistFile,
    showAgentEntry,
    live,
    onPickProvider,
    tab.chatId,
    tab.handoff,
    tab.provider,
    tab.id,
    tab.local,
    tab.running,
  ]);
  // Keep ComposerPet element referentially stable across streaming tokens so memo(Composer)
  // bails out unless pet-relevant tab state (running, status, unread, awaiting, provider, project) changes.
  const petSnapshotRef = useRef<{ key: string; tab: Tab }>({ key: "", tab });
  const petKey = `${tab.id}|${tab.projectId}|${tab.provider ?? ""}|${tab.status}|${tab.running ? 1 : 0}|${tab.unread ? 1 : 0}|${awaiting ? 1 : 0}`;
  if (petSnapshotRef.current.key !== petKey) {
    petSnapshotRef.current = { key: petKey, tab };
  }
  const petTab = petSnapshotRef.current.tab;
  const composerPet = useMemo(() => <ComposerPet tab={petTab} variant="dock" />, [petTab]);
  const startError = tab.error ?? "Could not start this session.";
  const startAgain = useCallback(() => onRestart(tab.id), [onRestart, tab.id]);
  const closeFind = useCallback(() => {
    if (composerMounted) setFocusRequest((current) => current + 1);
    else threadRef.current?.focus();
  }, [composerMounted]);
  const undoRestoreNotice = useCallback((noticeId: string) => onUndoRestore(tab.id, noticeId), [onUndoRestore, tab.id]);
  const continueFromNotice = useCallback(
    () => void send({ text: "Continue", attachments: [] }).catch(() => undefined),
    [send],
  );
  const showRunOutput = useCallback(() => onShowRun(tab.id), [onShowRun, tab.id]);
  const openProjectSettingsNotice = useCallback(
    (noticeId: string) => onProjectSettings(tab.projectId, { tabId: tab.id, noticeId }),
    [onProjectSettings, tab.id, tab.projectId],
  );
  // A match shown at the very end leaves the thread following, as reaching the end by hand would.
  const findShown = useCallback(() => {
    finding.current = false;
    const thread = threadRef.current;
    if (thread && thread.scrollHeight - thread.scrollTop - thread.clientHeight <= PIN_SLACK) pin(true);
  }, [pin]);

  /** Keys the prompt passes on: a page at a time, less the composer over the bottom, or either end. */
  const scrollThread = useCallback(
    (key: ThreadKey) => {
      const thread = threadRef.current;
      if (!thread) return;
      if (key === "Home" || key === "End") {
        thread.scrollTop = key === "Home" ? 0 : thread.scrollHeight;
        return;
      }
      const page = Math.max(80, thread.clientHeight - composerHeight - 40);
      thread.scrollBy({ top: key === "PageUp" ? -page : page });
    },
    [composerHeight],
  );

  const latestChanges = meta.latestChangesId;
  const restorable = meta.restorableUserIds;
  const lastUserTurnIndex = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i]?.user?.kind === "user") return i;
    }
    return -1;
  }, [turns]);
  const pathBase = useMemo(
    (): PathBase => ({ ...(cwd !== undefined ? { cwd } : {}), ...(homeDir ? { home: homeDir } : {}) }),
    [cwd, homeDir],
  );
  // The server dropped but the session is only waiting on it: the input
  // stays usable (prompts are held until it's back), so say why nothing moves.
  const offline = connection !== undefined && live && connection.status !== "connected";
  // A remote chat whose server is no longer saved: Resume has nowhere to go.
  const serverRemoved = !tab.local && connection === undefined;
  const dropped = offline || tab.lost?.reattaching === true;
  const seen = useMemo(() => {
    const step = dropped ? lastSeen(activeTurn, pathBase) : undefined;
    return step !== undefined ? `Last seen: ${step}` : undefined;
  }, [activeTurn, dropped, pathBase]);
  // The dial under way needs no second one; a refused token needs a new one, which Machines takes.
  const reconnection = useMemo(() => {
    if (connection === undefined) return undefined;
    if (connection.status === "blocked") return { label: "Open Machines", run: () => showMachines() };
    if (onReconnect === undefined || connection.status === "connecting" || connection.status === "connected") return undefined;
    return { label: "Reconnect now", run: () => onReconnect(connection.id) };
  }, [connection, onReconnect]);
  const connectionNotice = useMemo(
    () =>
      offline
        ? {
            status: connection.status,
            failed: connection.error !== undefined,
            // What its agent was at says more than where messages go, which the prompt shows once there is one.
            text: `${connectionLine(connection)} ${seen ?? "Messages will send when it's back."}`,
            detail: connection.error,
            action: reconnection,
          }
        : undefined,
    [connection, offline, reconnection, seen],
  );

  const stickyGroupId = tab.running && lastRow?.kind === "group" ? lastRow.id : undefined;
  const retryReplyId = !tab.running && live && lastReply !== undefined ? lastReply.id : undefined;
  const retryableId = !tab.running && live && retryable !== undefined ? retryable.id : undefined;
  const chordedId = chorded?.id;
  const hasComputerDesktop = computer?.desktop !== undefined && computer.desktop.id !== "mac";
  // Announce transitions once. Reading a live transcript on every token
  // would drown out the user typing into the composer.
  function progress() {
    if (active && stored && waking) return startingLabel(agent);
    if (!active || !live || offline) return "";
    if (pending?.computer?.kind === "handoff" || pending?.computer?.kind === "screen") return "Waiting for you to take over";
    if (pending) return pending.request.kind === "question" ? "Waiting for your answer" : "Waiting for your approval";
    if (tab.running) return "Agent working";
    if (lastUserTurnIndex < 0) return "";
    if (meta.lastTurnEnd === "failed") return "Turn failed";
    if (meta.lastTurnEnd === "stopped") return "Turn stopped";
    return "Turn complete";
  }

  return (
    <ChatLayout
      rootRef={chatRef}
      active={active}
      hasHistory={hasHistory}
      announce={<span className="visually-hidden" role="status">{progress()}</span>}
      thread={
      <div
        aria-label="Conversation"
        className="thread"
        ref={threadRef}
        style={{ "--composer-height": `${composerMounted ? composerHeight : 0}px` } as CSSProperties}
        role="region"
        // Focusable, so the keyboard scrolls it once it's clicked or tabbed into.
        tabIndex={0}
        onPointerDown={(event) => {
          if (event.button === 0) held.current = true;
          if (findTarget !== undefined) foundDone();
        }}
        onTouchStart={() => {
          touching.current = true;
        }}
        onTouchEnd={() => {
          touching.current = false;
        }}
        onTouchCancel={() => {
          touching.current = false;
        }}
        onScroll={(event) => {
          // A scroll still on its way when the chat was switched away.
          if (!active) return;
          // Coming back down to the end picks the follow up again; a move up
          // never does, or a slow trackpad stroke that starts within the
          // slack would be pinned straight back. Away from the end, only the
          // reader's own drag or swipe lets go here (the wheel and keys do
          // it themselves): layout that shrinks and regrows also moves
          // scrollTop up, and must not read as a scroll away.
          const element = event.currentTarget;
          const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
          const movedUp = element.scrollTop < lastScrollTop.current;
          if (distance <= PIN_SLACK && !movedUp) {
            if (!pinnedToBottom.current && !finding.current) pin(true);
          } else if (
            element.scrollTop < lastScrollTop.current - 1 &&
            (held.current || touching.current) &&
            pinnedToBottom.current
          ) {
            pin(false);
          }
          lastScrollTop.current = element.scrollTop;
          if (!pinnedToBottom.current) {
            if (scrollRafRef.current === undefined) {
              scrollRafRef.current = requestAnimationFrame(() => {
                scrollRafRef.current = undefined;
                checkApproval();
                if (!virtualize) return;
                const thread = threadRef.current;
                if (!thread) return;
                const top = thread.scrollTop;
                const height = thread.clientHeight || 900;
                if (
                  Math.abs(top - viewportRef.current.top) >= 120 ||
                  Math.abs(height - viewportRef.current.height) >= 120
                ) {
                  setViewport({ top, height });
                }
              });
            }
          }
        }}
        onWheel={(event: WheelEvent<HTMLDivElement>) => {
          // Let go on the wheel itself, before the smooth scroll it starts
          // has moved: the next streamed token would snap it back otherwise.
          const thread = event.currentTarget;
          if (findTarget !== undefined) foundDone();
          if (event.deltaY < 0 && thread.scrollTop > 0 && !scrollsInside(event.target, thread)) pin(false);
        }}
      >
        {hasHistory ? (
          <PathBaseContext.Provider value={pathBase}>
          <RecoveryContext.Provider value={recovering}>
            <RevealContext.Provider value={revealBus}>
              <ShowCallContext.Provider value={showCallRow}>
              <OpenFileContext.Provider value={tab.local || remoteChatId !== undefined ? openLink : undefined}>
                <ToolImageContext.Provider value={readImage}>
                <RemoteChatContext.Provider value={remoteChatId}>
                <ProjectScopeContext.Provider value={tab.local && tab.projectId !== NO_PROJECT && tab.mode !== "read-only"}>
                  <div className="thread-inner" ref={setInner} style={{ paddingBottom: composerMounted ? "calc(var(--composer-height) + var(--thread-gap))" : 32 }}>
                    {settledTurns.length > 0 && (
                      <SettledTurnsList
                        boardImages={boardImages}
                        boardVisualizations={boardVisualizations}
                        chatId={tab.chatId}
                        chatRunning={tab.running}
                        chordedId={chordedId}
                        following={following}
                        forkFrom={forkFrom}
                        hasComputerDesktop={hasComputerDesktop}
                        lastUserTurnIndex={lastUserTurnIndex}
                        latestChanges={latestChanges}
                        live={live}
                        local={tab.local}
                        observeHeight={virtualize ? observeTurnElement : undefined}
                        onComputerPopOut={computerPopOut}
                        onComputerShowTab={computerShowTab}
                        onComputerTakeOver={computerTakeOver}
                        onContinue={continueFromNotice}
                        onEdit={edit}
                        onOpenFile={openFile}
                        onOpenProjectSettings={openProjectSettingsNotice}
                        onReference={reference}
                        onRespondComputer={respondComputer}
                        onRespondPermission={respond}
                        onRestoreTurn={restoreTurn}
                        onRetry={retry}
                        onReview={review}
                        onShowRun={showRunOutput}
                        onUndoRestore={undoRestoreNotice}
                        restorable={restorable}
                        restoring={tab.restoring}
                        revealedKeys={revealedKeys}
                        summaryFor={summaryFor}
                        turnHeightsRef={turnHeightsRef}
                        turns={settledTurns}
                        viewport={viewport}
                        virtualize={virtualize}
                      />
                    )}
                    {activeTurn !== undefined && (
                      <TurnSection
                        allowContinue={!tab.running && live}
                        allowUndo={
                          !tab.running &&
                          live &&
                          tab.local &&
                          tab.restoring === undefined &&
                          (lastUserTurnIndex < 0 || turns.length - 1 >= lastUserTurnIndex)
                        }
                        boardImages={boardImages}
                        boardVisualizations={boardVisualizations}
                        chatId={tab.chatId}
                        chatRunning={tab.running}
                        chordedId={chordedId}
                        forkFrom={forkFrom}
                        hasComputerDesktop={hasComputerDesktop}
                        key={turnKeyOf(activeTurn)}
                        latestChanges={latestChanges}
                        live={live}
                        local={tab.local}
                        observeHeight={virtualize ? observeTurnElement : undefined}
                        onComputerPopOut={computerPopOut}
                        onComputerShowTab={computerShowTab}
                        onComputerTakeOver={computerTakeOver}
                        onContinue={continueFromNotice}
                        onEdit={edit}
                        onOpenFile={openFile}
                        onOpenProjectSettings={openProjectSettingsNotice}
                        onReference={reference}
                        onRespondComputer={respondComputer}
                        onRespondPermission={respond}
                        onRestoreTurn={restoreTurn}
                        onRetry={retry}
                        onReview={review}
                        onShowRun={showRunOutput}
                        onUndoRestore={undoRestoreNotice}
                        restorable={activeTurn.user?.kind === "user" && restorable.has(activeTurn.user.id)}
                        restoring={tab.restoring}
                        retryReplyId={retryReplyId}
                        retryableId={retryableId}
                        stickyGroupId={stickyGroupId}
                        summaryFor={summaryFor}
                        turn={activeTurn}
                        turnKey={turnKeyOf(activeTurn)}
                      />
                    )}
                    {returnedFrom !== undefined && onReturnDismiss !== undefined && (!tab.running || awaitingAnswer(tab)) && (
                      <ReturnLine
                        checklist={checklist}
                        since={returnedFrom}
                        tab={tab}
                        thread={threadRef}
                        onDismiss={onReturnDismiss}
                        onLeaveEnd={leaveEnd}
                        onReview={review}
                        onRunStep={onRunChecklistStep}
                      />
                    )}
                    {composerMounted && (
                      <ReplyAnnotator
                        active={active}
                        held={heldQuotes}
                        layer={inner}
                        paneId={tab.id}
                        quoted={quoted}
                        ranges={quotedRanges}
                        onAdd={addPassage}
                      />
                    )}
                  </div>
                </ProjectScopeContext.Provider>
                </RemoteChatContext.Provider>
                </ToolImageContext.Provider>
              </OpenFileContext.Provider>
              </ShowCallContext.Provider>
            </RevealContext.Provider>
          </RecoveryContext.Provider>
          </PathBaseContext.Provider>
        ) : stored ? null : waking ? (
          <div className="pane-status" role="status">
            <Loader2 className="spin" size={16} />
            <span>{startingLabel(agent)}</span>
          </div>
        ) : failed ? (
          <div className="pane-status">
            {/* The scrim sits on a wrapper: on the scrolling error its patch would scroll away with the text. */}
            <div className="pane-failure" data-scrim>
              <TriangleAlert size={16} />
              <div className="pane-error" role="alert">{tab.error ?? "Could not start this session."}</div>
              <Button size="sm" onClick={() => onRestart(tab.id)}>
                <RotateCcw size={12} /> Try again
              </Button>
            </div>
          </div>
        ) : (
          // The composer below asks; this only says who's listening.
          <div className="pane-status pane-empty">
            {tab.provider !== undefined && <BrandIcon brand={PROVIDER_BRANDS[tab.provider]} size={20} />}
            <span>New chat with {agent ?? "your agent"}</span>
          </div>
        )}
      </div>
      }
      findBar={hasHistory && (
        <FindBar
          active={active}
          bottomInset={composerMounted ? composerHeight : 0}
          bus={revealBus}
          following={following}
          inner={inner}
          onClose={closeFind}
          onOpenChange={setFindOpen}
          onShowMatch={holdForFind}
          onShown={findShown}
          onTakeOver={foundDone}
          pathBase={pathBase}
          ready={findOpen && findReady}
          target={findTarget}
          threadRef={threadRef}
          turns={findOpen ? turns : EMPTY_TURNS_LIST}
        />
      )}
      sideChat={side !== null && tab.chatId !== undefined && (
        <SideChat
          active={active}
          censorSwearWords={censorSwearWords}
          chatId={tab.chatId}
          key={side.key}
          provider={tab.provider}
          request={side.request}
          onClose={closeSide}
          onQuote={reference}
        />
      )}
      jump={hasHistory && !following && (
        <div className="jump-anchor">
          <ItemButton
            kind="trigger"
            className="jump-latest"
            data-awaiting={approvalBelow ? "true" : "false"}
            onClick={jumpToLatest}
            style={{ bottom: (composerMounted ? composerHeight : 0) + 12 }}
          >
            {approvalBelow ? <ShieldQuestion size={14} /> : <ArrowDown size={14} />}
            {approvalBelow ? pending?.request.kind === "question" ? "Needs an answer" : "Needs approval" : "Jump to latest"}
          </ItemButton>
        </div>
      )}
      footer={!composerMounted && serverRemoved ? (
        <div className="ended-bar" role="status">
          <span>Server removed. Add it again in Settings → Machines.</span>
        </div>
      ) : !composerMounted && tab.lost?.reattaching === true ? (
        <div className="ended-bar" role="status">
          <Loader2 className="spin" size={12} />
          <span className="ended-text">
            {connection !== undefined ? connectionLine(connection) : "Reconnecting…"}{seen !== undefined && ` ${seen}`}
          </span>
          {reconnection !== undefined && <Button size="sm" onClick={reconnection.run}>{reconnection.label}</Button>}
        </div>
      ) : tab.ended && tab.status !== "error" && tab.expired === true ? (
        <div className="ended-bar">
          <span className="ended-text" role="status">
            {tab.provider ? PROVIDER_LABELS[tab.provider] : "The agent"} no longer has this session.
          </span>
          <Button
            size="sm"
            onClick={() => onRestart(tab.id)}
            title="The new session is handed the conversation so far"
          >
            <RotateCcw size={12} /> Continue in a new session
          </Button>
        </div>
      ) : !composerMounted ? (
        <div className="ended-bar">
          <span className="ended-text" role="status">
            {tab.lost?.removed === true
              ? "This chat's server was added back."
              : tab.lost !== undefined
                ? "This session stopped unexpectedly."
                : "This session ended."}
            {tab.lost !== undefined && tab.lost.removed !== true && tab.lost.reason !== "" && (
              <span className="ended-reason" title={tab.lost.reason}>
                {tab.lost.reason}
              </span>
            )}
          </span>
          <Button size="sm" onClick={() => onRestart(tab.id)}>
            <RotateCcw size={12} /> Resume
          </Button>
        </div>
      ) : (
        <Composer
          followUp={followUp}
          vimMode={vimMode}
          censorSwearWords={censorSwearWords}
          pet={composerPet}
          attachmentsSupported={tab.attachmentsSupported}
          {...(connection?.maxUploadBytes !== undefined ? { maxAttachmentBytes: connection.maxUploadBytes } : {})}
          chatId={tab.chatId ?? ""}
          contextItems={composerContext.items}
          disabled={!stored && (!live || (tab.handoff !== undefined && blockedReason !== undefined))}
          disabledReason={tab.handoff ? blockedReason : undefined}
          waiting={stored ? waking ? "starting" : "failed" : undefined}
          {...(stored && failed ? { startError, onStartAgain: startAgain } : {})}
          initialDraft={draft.current}
          hasHistory={tab.items.length > 0}
          focusRequest={focusRequest}
          focused={active}
          mode={tab.mode}
          modes={connection?.permissionModes}
          modeUnknown={tab.modeUnknown === true}
          remote={!tab.local}
          hiddenModels={hiddenModels}
          model={selection.model}
          models={selection.models}
          modelDiscoveryError={selection.modelDiscoveryError}
          onRetryModels={retryModels}
          delegates={tab.local && tab.startedBy === undefined && canDelegate(selection.provider)}
          projectId={tab.projectId}
          modelChangeSupported={!!tab.handoff || tab.modelChangeSupported}
          provider={selection.provider ?? "claude"}
          running={tab.running}
          sessionId={tab.sessionId ?? ""}
          effort={selection.effort}
          effortSupported={selection.effortSupported}
          fastMode={selection.fastMode}
          queue={tab.queue}
          {...(tab.steering !== undefined ? { steering: tab.steering } : {})}
          joinsTurns={tab.joinsTurns === true}
          {...(composerBanner !== undefined ? { banner: composerBanner } : {})}
          prefill={tab.prefill}
          fileTarget={fileTarget}
          remoteTarget={tab.projectId === NO_PROJECT ? null : remoteTarget}
          builtins={builtins}
          agents={agents}
          history={history}
          {...(connectionNotice !== undefined ? { connectionNotice } : {})}
          onAddContext={composerContext.addItem}
          quotePassage={quotePassage}
          sentPassages={sentPassages}
          onQuotedChange={setQuoted}
          onHeightChange={setComposerHeight}
          onInterrupt={interrupt}
          onModeChange={changeMode}
          onModelChange={changeModel}
          onEffortChange={changeEffort}
          onFastModeChange={changeFastMode}
          onCancelQueued={cancelQueued}
          onHoldQueued={holdQueued}
          onEditQueued={editQueued}
          onQueuedEditMissed={queuedEditMissed}
          {...(tab.running || tab.queue.some((entry) => entry.held) ? { onSteerQueued: steerQueued } : {})}
          onPrefillApplied={prefillApplied}
          onBuiltin={builtin}
          onDraftChange={draftChange}
          onRemoveContext={composerContext.removeItem}
          onScrollThread={scrollThread}
          onSend={send}
          onSentAway={sentAway}
        />
      )}
    />
  );
}

function startingLabel(agent: string | undefined): string {
  return agent !== undefined ? `Starting ${agent}…` : "Starting…";
}

/** Capture the selected prompt before asking, so confirmation retries that exact message. */
export function retryConfirmation(
  tab: Tab,
  userItemId: string | undefined,
  resend: (tabId: string, itemId: string, text: string) => void,
  retryLast: (tabId: string) => void,
) {
  const item = userItemId === undefined ? undefined : tab.items.find((entry) => entry.id === userItemId);
  if (userItemId !== undefined && item?.kind !== "user") return;
  return {
    title: "Retry message?",
    body: item?.kind === "user"
      ? (tab.running ? "This stops the current run. " : "") +
        "Klein will resend this message with only the earlier conversation. The original chat stays in history. Files stay as they are."
      : "Klein will run the last message again in this chat. Files stay as they are.",
    confirmLabel: "Retry",
    cancelDefault: true,
    run: () => {
      if (item?.kind === "user") resend(tab.id, item.id, item.text);
      else retryLast(tab.id);
    },
  };
}

const UserMessage = memo(function UserMessage({
  item,
  live,
  local,
  restorable,
  running,
  onReference,
  onEdit,
  onRetry,
  onRewind,
}: {
  item: Extract<TimelineRow, { kind: "user" }>;
  live: boolean;
  local: boolean;
  /** A checkpoint from before this prompt exists to rewind to. */
  restorable: boolean;
  running: boolean;
  onReference: (text: string, from?: Element) => void;
  onEdit: (userItemId: string, text: string) => void | Promise<void>;
  onRetry: (userItemId: string) => void;
  onRewind: (turnId: string) => void;
}) {
  const settled = live && !running;
  // A retried prompt rewinds to before its first attempt.
  const turnId = item.restoreTurnId ?? item.turnId;
  const handleEdit = useCallback(
    (text: string) => onEdit(item.id, text),
    [onEdit, item.id],
  );
  const handleRewind = useCallback(() => {
    if (turnId !== undefined) onRewind(turnId);
  }, [onRewind, turnId]);
  return (
    <Message
      findId={item.id}
      role="user"
      text={item.text}
      {...(item.attachments !== undefined ? { attachments: item.attachments } : {})}
      {...(item.references !== undefined ? { references: item.references } : {})}
      {...(item.from !== undefined ? { from: item.from } : {})}
      onReference={onReference}
      {...(live && item.from === undefined ? { onEdit: handleEdit, editRunning: running, onRetry: () => onRetry(item.id) } : {})}
      {...(settled && local && restorable && turnId !== undefined ? { onRewind: handleRewind } : {})}
    />
  );
});

type TurnHeightObserver = (key: string, el: HTMLElement | null, prevEl: HTMLElement | null) => void;

interface SharedTurnCallbacks {
  forkFrom: (userItemId: string) => () => void;
  summaryFor: (itemId: string) => (summary: ReplySummary | undefined) => void;
  boardImages: (replyId: string, work: TimelineRow[]) => readonly BoardImage[];
  boardVisualizations: (replyId: string, work: TimelineRow[]) => readonly ShownViz[];
  onEdit: (userItemId: string, text: string) => void | Promise<void>;
  onReference: (text: string, from?: Element) => void;
  onRestoreTurn: (turnId: string) => void;
  onUndoRestore: (noticeId: string) => void;
  onOpenFile: (path: string) => void;
  onReview: () => void;
  onRetry: (userItemId?: string) => void;
  onContinue: () => void;
  onShowRun: () => void;
  onOpenProjectSettings: (noticeId: string) => void;
  onRespondPermission: (
    requestId: string,
    allow: boolean,
    scope: "once" | "session" | "project",
    answers?: Record<string, string[]>,
  ) => void;
  onRespondComputer: (promptId: string, answer: PromptAnswer) => void;
  onComputerTakeOver: () => void;
  onComputerPopOut: () => void;
  onComputerShowTab: (agentTab: number) => void;
}

interface SettledTurnsListProps extends SharedTurnCallbacks {
  turns: readonly TurnBlock[];
  virtualize: boolean;
  following: boolean;
  viewport: { top: number; height: number };
  revealedKeys: ReadonlySet<string>;
  turnHeightsRef: React.MutableRefObject<Map<string, number>>;
  observeHeight: TurnHeightObserver | undefined;
  chatId: string | undefined;
  chatRunning: boolean;
  live: boolean;
  local: boolean;
  restorable: ReadonlySet<string>;
  restoring: string | undefined;
  latestChanges: string | undefined;
  chordedId: string | undefined;
  hasComputerDesktop: boolean;
  lastUserTurnIndex: number;
}

/**
 * All historical turns before the active tail turn. Because `derived.settledTurns`
 * keeps exact array identity across every streaming frame in the active turn,
 * this entire list (and its placeholder mask) bails out in O(1) while streaming.
 */
const SettledTurnsList = memo(function SettledTurnsList({
  turns,
  virtualize,
  following,
  viewport,
  revealedKeys,
  turnHeightsRef,
  observeHeight,
  chatId,
  chatRunning,
  live,
  local,
  restorable,
  restoring,
  latestChanges,
  chordedId,
  hasComputerDesktop,
  lastUserTurnIndex,
  ...callbacks
}: SettledTurnsListProps) {
  const mountedTurnMask = useMemo(() => {
    if (!virtualize) return null;
    const count = turns.length;
    // Active turn counts as 1 of TAIL_PINNED_TURNS; keep TAIL_PINNED_TURNS - 1 settled tail turns mounted.
    const pinnedSettled = Math.max(0, TAIL_PINNED_TURNS - 1);
    const tailStart = Math.max(0, count - pinnedSettled);
    const mask = new Uint8Array(count);
    for (let i = tailStart; i < count; i += 1) mask[i] = 1;
    const heights = turnHeightsRef.current;
    const minY = viewport.top - OVERSCAN_PX;
    const maxY = viewport.top + viewport.height + OVERSCAN_PX;
    let y = 0;
    for (let i = 0; i < tailStart; i += 1) {
      const turn = turns[i]!;
      const key = turnKeyOf(turn);
      const h = heights.get(key) ?? estimateTurnHeight(turn);
      const inView = !following && y + h >= minY && y <= maxY;
      if (inView || revealedKeys.has(key) || turnHasOpenPermission(turn)) {
        mask[i] = 1;
      }
      y += h + TURN_GAP_PX;
    }
    return mask;
  }, [following, revealedKeys, turnHeightsRef, turns, viewport, virtualize]);

  return (
    <>
      {turns.map((turn, turnIndex) => {
        const key = turnKeyOf(turn);
        if (mountedTurnMask !== null && mountedTurnMask[turnIndex] === 0) {
          const height = turnHeightsRef.current.get(key) ?? estimateTurnHeight(turn);
          return (
            <div
              aria-hidden="true"
              className="turn-placeholder"
              data-turn-id={key}
              key={key}
              style={{ height }}
            />
          );
        }
        const isLatestUserTurn = lastUserTurnIndex < 0 || turnIndex >= lastUserTurnIndex;
        return (
          <TurnSection
            allowContinue={false}
            allowUndo={!chatRunning && live && local && restoring === undefined && isLatestUserTurn}
            chatId={chatId}
            chatRunning={chatRunning}
            chordedId={chordedId}
            hasComputerDesktop={hasComputerDesktop}
            key={key}
            latestChanges={latestChanges}
            live={live}
            local={local}
            observeHeight={observeHeight}
            restorable={turn.user?.kind === "user" && restorable.has(turn.user.id)}
            restoring={restoring}
            retryReplyId={undefined}
            retryableId={undefined}
            stickyGroupId={undefined}
            turn={turn}
            turnKey={key}
            {...callbacks}
          />
        );
      })}
    </>
  );
});

interface TurnSectionProps extends SharedTurnCallbacks {
  turn: TurnBlock;
  turnKey: string;
  chatId: string | undefined;
  chatRunning: boolean;
  live: boolean;
  local: boolean;
  restorable: boolean;
  restoring: string | undefined;
  latestChanges: string | undefined;
  stickyGroupId: string | undefined;
  retryReplyId: string | undefined;
  retryableId: string | undefined;
  chordedId: string | undefined;
  hasComputerDesktop: boolean;
  allowUndo: boolean;
  allowContinue: boolean;
  observeHeight: TurnHeightObserver | undefined;
}

interface RowRenderContext {
  chatId: string | undefined;
  chatRunning: boolean;
  local: boolean;
  restoring: string | undefined;
  latestChanges: string | undefined;
  /** The turn's last test run, for its changes; null when it is known to have run none. */
  tests?: TestRun | null;
  stickyGroupId: string | undefined;
  retryReplyId: string | undefined;
  retryableId: string | undefined;
  chordedId: string | undefined;
  hasComputerDesktop: boolean;
  allowUndo: boolean;
  turnRunning: boolean;
  originId: string | undefined;
  tailLastNoticeIndex: number;
  /** What the turn did before it failed. */
  before?: string | undefined;
  forkFrom: (userItemId: string) => () => void;
  summaryFor: (itemId: string) => (summary: ReplySummary | undefined) => void;
  onReference: (text: string, from?: Element) => void;
  onRestoreTurn: (turnId: string) => void;
  onUndoRestore: (noticeId: string) => void;
  onOpenFile: (path: string) => void;
  onReview: () => void;
  onRetry: () => void;
  onContinue: () => void;
  onShowRun: () => void;
  onOpenProjectSettings: (noticeId: string) => void;
  onRespondPermission: (
    requestId: string,
    allow: boolean,
    scope: "once" | "session" | "project",
    answers?: Record<string, string[]>,
  ) => void;
  onRespondComputer: (promptId: string, answer: PromptAnswer) => void;
  onComputerTakeOver: () => void;
  onComputerPopOut: () => void;
  onComputerShowTab: (agentTab: number) => void;
}

function renderTimelineRow(
  item: TimelineRow,
  inWork: boolean,
  tailIndex: number,
  ctx: RowRenderContext,
  board?: { images: readonly BoardImage[]; visualizations: readonly ShownViz[] },
) {
  switch (item.kind) {
    case "group":
      return <WorkGroup key={item.id} row={item} sticky={item.id === ctx.stickyGroupId} />;
    case "assistant":
      return (
        <Message
          id={item.id}
          key={item.id}
          role="assistant"
          streaming={item.streaming}
          text={item.text}
          showActions={!inWork && !ctx.turnRunning}
          onReference={ctx.onReference}
          findId={item.id}
          {...(item.summary !== undefined ? { summary: item.summary } : {})}
          {...(board !== undefined ? board : {})}
          onSummary={ctx.summaryFor(item.id)}
          {...(item.id === ctx.retryReplyId ? { onRetry: ctx.onRetry } : {})}
          {...(ctx.originId !== undefined && ctx.chatId !== undefined && !ctx.turnRunning
            ? { onFork: ctx.forkFrom(ctx.originId) }
            : {})}
        />
      );
    case "changes":
      return (
        <ChangesCard
          item={item}
          key={item.id}
          latest={item.id === ctx.latestChanges}
          {...(ctx.tests !== undefined ? { tests: ctx.tests } : {})}
          {...(ctx.restoring !== undefined ? { restoring: ctx.restoring === item.turnId ? "this" : "other" } : {})}
          {...(ctx.local ? { onOpenFile: ctx.onOpenFile, onReview: ctx.onReview } : {})}
          {...(ctx.local && !ctx.chatRunning ? { onRestore: ctx.onRestoreTurn } : {})}
        />
      );
    case "reasoning":
      return <Reasoning item={item} key={item.id} kept={inWork} />;
    case "tool":
      return null;
    case "subagent":
      return <Subagent item={item} key={item.id} />;
    case "plan":
      return <Plan item={item} key={item.id} />;
    case "permission":
      return (
        <Permission
          item={item}
          key={item.id}
          shortcuts={item.id === ctx.chordedId}
          onRespond={ctx.onRespondPermission}
          onComputer={ctx.onRespondComputer}
          {...(ctx.hasComputerDesktop ? { onComputerTakeOver: ctx.onComputerTakeOver, onComputerPopOut: ctx.onComputerPopOut } : {})}
          {...(ctx.chatId !== undefined ? { onComputerShowTab: ctx.onComputerShowTab } : {})}
        />
      );
    case "notice": {
      const setup = item.setup?.report;
      const { computer, runId, workspaceId } = setup ?? {};
      const canUndo = item.undoTurns !== undefined && ctx.allowUndo;
      const canContinue = !inWork && tailIndex === ctx.tailLastNoticeIndex && item.continuable === true;
      return (
        <Notice
          item={item}
          key={item.id}
          {...(item.id === ctx.retryableId ? { onRetry: ctx.onRetry, before: ctx.before } : {})}
          {...(canUndo ? { onUndo: () => ctx.onUndoRestore(item.id) } : {})}
          {...(canContinue ? { onContinue: ctx.onContinue } : {})}
          {...(runId !== undefined && computer !== undefined ? { onShowOutput: () => showRemoteJob(runId) }
            : runId !== undefined && ctx.local ? { onShowOutput: ctx.onShowRun } : {})}
          {...(setup !== undefined && computer !== undefined && workspaceId !== undefined && asksAboutSecrets(setup)
            ? { onSecrets: (send: boolean) => answerSecrets({ workspaceId, computer, send }) } : {})}
          {...(setup !== undefined &&
          setup.command === undefined &&
          (setup.untrusted !== undefined || setup.configError !== undefined) &&
          (ctx.local || computer !== undefined)
            ? { onOpenSettings: () => ctx.onOpenProjectSettings(item.id) }
            : {})}
        />
      );
    }
    default:
      return null;
  }
}

/** Memoized prefix of rows in a long single turn so streaming the trailing row skips earlier rows in O(1). */
const WorkRowPrefix = memo(function WorkRowPrefix({
  rows,
  inWork,
  ctx,
}: {
  rows: readonly TimelineRow[];
  inWork: boolean;
  ctx: RowRenderContext;
}) {
  return <>{rows.map((item) => renderTimelineRow(item, inWork, -1, ctx))}</>;
});

const EMPTY_ROWS: readonly TimelineRow[] = [];
const EMPTY_TURNS_LIST: readonly TurnBlock[] = [];

/**
 * Renders a turn's `work` list with prefix structural sharing: when a mega-turn
 * streams tool outputs or updates its trailing workgroup/subagent, all earlier
 * rows skip React reconciliation completely.
 */
const TurnWorkRows = memo(function TurnWorkRows({
  work,
  inWork,
  prefixCtx,
  lastCtx,
}: {
  work: readonly TimelineRow[];
  inWork: boolean;
  prefixCtx: RowRenderContext;
  lastCtx: RowRenderContext;
}) {
  const prevPrefixRef = useRef<readonly TimelineRow[]>(EMPTY_ROWS);
  const prefix = useMemo(() => {
    const len = work.length - 1;
    if (len <= 0) return EMPTY_ROWS;
    const prev = prevPrefixRef.current;
    if (prev.length === len) {
      let same = true;
      for (let i = len - 1; i >= 0; i -= 1) {
        if (prev[i] !== work[i]) {
          same = false;
          break;
        }
      }
      if (same) return prev;
    }
    const next = work.slice(0, len);
    prevPrefixRef.current = next;
    return next;
  }, [work]);

  const last = work.length > 0 ? work[work.length - 1] : undefined;
  return (
    <>
      {prefix.length > 0 && <WorkRowPrefix ctx={prefixCtx} inWork={inWork} rows={prefix} />}
      {last !== undefined && renderTimelineRow(last, inWork, -1, lastCtx)}
    </>
  );
});

/**
 * One turn in the conversation, memoized so streaming tokens in the active turn
 * never reconcile or re-render settled historical turns.
 */
const TurnSection = memo(function TurnSection({
  turn,
  turnKey,
  chatId,
  chatRunning,
  live,
  local,
  restorable,
  restoring,
  latestChanges,
  stickyGroupId,
  retryReplyId,
  retryableId,
  chordedId,
  hasComputerDesktop,
  allowUndo,
  allowContinue,
  observeHeight,
  forkFrom,
  summaryFor,
  boardImages,
  boardVisualizations,
  onEdit,
  onReference,
  onRestoreTurn,
  onUndoRestore,
  onOpenFile,
  onReview,
  onRetry,
  onContinue,
  onShowRun,
  onOpenProjectSettings,
  onRespondPermission,
  onRespondComputer,
  onComputerTakeOver,
  onComputerPopOut,
  onComputerShowTab,
}: TurnSectionProps) {
  const blockRef = useRef<HTMLDivElement>(null);
  const observedRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (observeHeight === undefined) return;
    const el = blockRef.current;
    observeHeight(turnKey, el, observedRef.current);
    observedRef.current = el;
    return () => {
      observeHeight(turnKey, null, observedRef.current);
      observedRef.current = null;
    };
  }, [observeHeight, turnKey]);

  const workCount = useMemo(() => turn.work.filter(drawsWork).length, [turn.work]);
  const result = useMemo(() => blockResult(turn.work, turn.earlier, turn.user), [turn.earlier, turn.user, turn.work]);
  // The changes under the reply have the files and the tests; the head says the rest.
  const changesShown = turn.tail.some((row) => row.kind === "changes");
  const facts = useMemo(() => {
    const { run, edited } = result;
    const parts = turn.running
      ? [edited > 0 ? `${pluralize(edited, "file")} edited` : undefined, run !== undefined && !run.stale ? testFactInline(run) : undefined]
      : [run !== undefined && !changesShown && turn.cutAt === undefined ? testFactInline(run) : undefined, turnAgentSummary(turn.work)?.replaceAll(" · ", ", ")];
    return parts.filter(Boolean).join(", ") || undefined;
  }, [changesShown, result, turn.cutAt, turn.running, turn.work]);
  const awaitingWork = useMemo(
    () => turn.work.some((row) => row.kind === "permission" && row.resolved === undefined),
    [turn.work],
  );
  // A block a steered prompt cut short ended there; the turn's outcome is the last block's.
  const outcome = turn.cutAt !== undefined ? undefined : turn.origin?.turnOutcome;

  // Determine the last notice index in `turn.tail` that may still offer Continue.
  const tailLastNoticeIndex = useMemo(() => {
    if (!allowContinue) return -1;
    let last = -1;
    for (let i = turn.tail.length - 1; i >= 0; i -= 1) {
      const row = turn.tail[i]!;
      if (row.kind !== "notice") break;
      if (row.retryable === true || row.continuable === true) {
        last = i;
        break;
      }
    }
    return last;
  }, [allowContinue, turn.tail]);

  // What the turn did before the failure that can be retried now.
  const failedHere = retryableId !== undefined && turn.tail.some((row) => row.id === retryableId);
  const before = useMemo(() => (failedHere ? workBefore([...turn.work, ...turn.tail]) : undefined), [failedHere, turn.work, turn.tail]);

  // Keep `workPrefixCtx` stable while `stickyGroupId` or `turn.tail` changes so
  // `WorkRowPrefix` skips earlier rows in a mega-turn in O(1); only the trailing
  // work row can ever match `stickyGroupId`.
  const workPrefixCtx = useMemo<RowRenderContext>(
    () => ({
      chatId,
      chatRunning,
      local,
      restoring,
      latestChanges,
      stickyGroupId: undefined,
      retryReplyId: undefined,
      retryableId: undefined,
      chordedId,
      hasComputerDesktop,
      allowUndo,
      turnRunning: turn.running,
      originId: turn.origin?.id,
      tailLastNoticeIndex: -1,
      forkFrom,
      summaryFor,
      onReference,
      onRestoreTurn,
      onUndoRestore,
      onOpenFile,
      onReview,
      onRetry,
      onContinue,
      onShowRun,
      onOpenProjectSettings,
      onRespondPermission,
      onRespondComputer,
      onComputerTakeOver,
      onComputerPopOut,
      onComputerShowTab,
    }),
    [
      allowUndo,
      chatId,
      chatRunning,
      chordedId,
      forkFrom,
      hasComputerDesktop,
      latestChanges,
      local,
      onComputerPopOut,
      onComputerShowTab,
      onComputerTakeOver,
      onContinue,
      onOpenFile,
      onOpenProjectSettings,
      onReference,
      onRespondComputer,
      onRespondPermission,
      onRestoreTurn,
      onRetry,
      onReview,
      onShowRun,
      onUndoRestore,
      restoring,
      summaryFor,
      turn.origin?.id,
      turn.running,
    ],
  );

  const workLastCtx = useMemo<RowRenderContext>(
    () => (stickyGroupId === undefined ? workPrefixCtx : { ...workPrefixCtx, stickyGroupId }),
    [stickyGroupId, workPrefixCtx],
  );

  const tailCtx: RowRenderContext = {
    ...workLastCtx,
    before,
    retryReplyId,
    retryableId,
    tailLastNoticeIndex,
    ...(result.run !== undefined ? { tests: result.run } : result.complete ? { tests: null } : {}),
  };

  const workChildren = useMemo(
    () =>
      turn.work.length > 0 ? (
        <TurnWorkRows inWork={turn.user !== null} lastCtx={workLastCtx} prefixCtx={workPrefixCtx} work={turn.work} />
      ) : null,
    [turn.user, turn.work, workLastCtx, workPrefixCtx],
  );

  // Folded, the agent's last words stay where they were read until its next ones.
  const [stepsOpen, setStepsOpen] = useState(false);
  const words = useMemo(() => (turn.running && !stepsOpen && turn.user !== null && !turn.tail.some((row) => row.kind === "assistant") ? latestWords(turn.work) : undefined),
    [stepsOpen, turn.running, turn.tail, turn.user, turn.work]);

  // A run of many agents is what the turn is about while it goes on, and can outlast it: it stays in sight too.
  const runs = useMemo(
    () => (stepsOpen || turn.user === null ? [] : turn.work.filter((row) => row.kind === "subagent" && isWorkflow(row) && (turn.running || row.status === "running"))),
    [stepsOpen, turn.running, turn.user, turn.work],
  );

  // Where it started, while the turn goes on. Nothing stands under a finished reply.
  const belowWords = (run: TimelineRow) => turn.running && turn.late?.includes(run.id) === true;

  const base = useContext(PathBaseContext);
  const step = turn.running ? turn.tail.some((item) => item.kind === "assistant" && item.streaming) ? "Writing" : currentStep(turn.work, base) : undefined;

  // Keep media outside the folding work log until a final reply can host it.
  // Stopped or steered turns may never get that reply. A paired computer only
  // hands out what a finished reply shows.
  const reply = turn.tail[0];
  const boardOnReply = !turn.running && reply?.kind === "assistant" && !reply.streaming;
  const mediaPreview = useMemo(() => {
    if (!local || boardOnReply) return null;
    const media = turnVisualizations(turn.work).filter((viz) => viz.media !== undefined);
    return media.length > 0 ? <VizBoard visualizations={media} /> : null;
  }, [local, boardOnReply, turn.work]);

  const intrinsicStyle = useMemo(
    () => (turn.running ? undefined : { containIntrinsicBlockSize: `auto ${estimateTurnHeight(turn)}px` }),
    [turn],
  );

  return (
    <div
      className="turn-block"
      data-settled={turn.running ? "false" : "true"}
      data-turn-id={turnKey}
      ref={blockRef}
      style={intrinsicStyle}
    >
      {turn.user?.kind === "user" && (
        <UserMessage
          item={turn.user}
          live={live && restoring === undefined}
          local={local}
          restorable={restorable}
          running={chatRunning}
          onEdit={onEdit}
          onReference={onReference}
          onRetry={onRetry}
          onRewind={onRestoreTurn}
        />
      )}
      {turn.user?.kind === "steer" && (
        <Message
          findId={turn.user.id}
          role="user"
          steered
          text={turn.user.text}
          {...(turn.user.attachments !== undefined ? { attachments: turn.user.attachments } : {})}
          {...(turn.user.references !== undefined ? { references: turn.user.references } : {})}
          {...(turn.user.from !== undefined ? { from: turn.user.from } : {})}
          onReference={onReference}
        />
      )}
      {/* A turn that simply finished with nothing to show gets no head at all; it eases shut rather than jumping. */}
      {turn.user !== null && (
        <Collapse open={turn.running || workCount > 0 || outcome !== undefined}>
          <TurnWork
            facts={facts}
            onOpen={setStepsOpen}
            awaiting={awaitingWork}
            count={workCount}
            endedAt={turn.cutAt ?? turn.origin?.turnEndedAt}
            findId={turn.user.id}
            outcome={outcome}
            running={turn.running}
            step={step}
            startedAt={turn.user.at}
            {...(turn.user.localAt !== undefined ? { runningSince: turn.user.localAt } : {})}
            waiting={turn.user.kind === "user" && turn.user.waiting === true}
          >
            {workChildren}
          </TurnWork>
        </Collapse>
      )}
      {turn.user === null && workChildren}
      {mediaPreview}
      {[
        ...(words !== undefined ? [renderTimelineRow(words, true, -1, workPrefixCtx)] : []),
        ...runs.filter((run) => !belowWords(run)).map((run) => renderTimelineRow(run, true, -1, workPrefixCtx)),
        ...turn.tail.map((item, index) =>
        renderTimelineRow(
          item,
          false,
          index,
          tailCtx,
          index === 0 && boardOnReply
            ? { images: boardImages(item.id, turn.work), visualizations: boardVisualizations(item.id, turn.work) }
            : undefined,
        )),
        ...runs.filter(belowWords).map((run) => renderTimelineRow(run, true, -1, workPrefixCtx)),
      ]}
    </div>
  );
});
