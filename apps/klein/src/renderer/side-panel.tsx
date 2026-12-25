import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  BookOpen,
  Check,
  ExternalLink,
  FolderTree,
  GitBranch,
  GitCompareArrows,
  GitMerge,
  GitPullRequest,
  Globe2,
  ListChecks,
  Loader2,
  Monitor,
  RefreshCw,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from "./icons/index.js";
import { Button, Checkbox, IconButton, TextArea, TextField } from "./controls.js";
import { NO_PROJECT } from "../shared/ipc.js";
import type { DirTarget, FileDiff, GitFile, GitStatus, MergePreview, RunEnd, WorktreeInfo } from "../shared/ipc.js";
import type { TerminalCache } from "./terminal.js";
import type { LiveUiToken } from "./live-ui-frame.js";
import { MergeCard } from "./merge-card.js";
import { parseAnsi, type AnsiSegment, type AnsiStyle } from "./ansi.js";
import { DiffStat, FileDiffRow, MAX_ROWS } from "./diff.js";
import { focusComposer, modalOpen } from "./hooks.js";
import { ConfirmDialog } from "./menu.js";
import { BrowserSurface } from "./panel-browser.js";
import { FileSurface, FilesSurface } from "./panel-files.js";
import { PanelLauncher, type LaunchOption } from "./panel-launcher.js";
import { PanelShell, type SurfaceStatus } from "./panel-shell.js";
import { activeSurface, type PanelAction, type PanelState, type Surface, type SurfaceKind } from "./panel-surfaces.js";

const PanelTerminal = lazy(() => import("./panel-terminal.js"));

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A window focus this soon after the last refresh doesn't start another. */
const FOCUS_REFRESH_GAP_MS = 2_000;

/** Both halves of a rename, so staging or discarding it never splits it in two. */
function pathsOf(file: FileDiff): string[] {
  return file.oldPath !== undefined ? [file.path, file.oldPath] : [file.path];
}

/** Rows for files git status lists, when their diff couldn't be read. */
function rowsFromStatus(status: GitStatus): FileDiff[] {
  return status.files.map((file) => ({
    path: file.path,
    ...(file.oldPath !== undefined ? { oldPath: file.oldPath } : {}),
    status: file.oldPath !== undefined || file.code.includes("R")
      ? "renamed"
      : file.untracked || file.code.includes("A")
        ? "added"
        : file.code.includes("D")
          ? "deleted"
          : "modified",
    additions: 0,
    deletions: 0,
    patch: "",
    truncated: true,
  }));
}

/** The folder most of `files` sit in, when one holds most of them (node_modules, say). */
function bulkFolder(files: readonly FileDiff[]): string | undefined {
  const counts = new Map<string, number>();
  for (const file of files) {
    const top = file.path.split("/")[0];
    if (top !== undefined && top !== file.path) counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  const [folder, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return folder !== undefined && count !== undefined && count > files.length / 2 ? folder : undefined;
}

/** Tell the sidebar's branch badges that Klein just changed something they show. */
function announceGitChange(): void {
  window.dispatchEvent(new Event("klein:git-changed"));
}

/** A target as a value: workflow runs, drafts and chats of one project never share a key. */
export function targetKey(target: DirTarget): string {
  return `${target.projectId}:${target.workflowId !== undefined ? `wf:${target.workflowId}` : (target.chatId ?? "")}`;
}

/**
 * The starting folder key for changes, command approvals and terminals.
 */
export function runFolder(target: DirTarget, worktree: WorktreeInfo | undefined, executionCwd?: string): string {
  return executionCwd ?? worktree?.path ?? (target.workflowId !== undefined || target.projectId === NO_PROJECT ? targetKey(target) : target.projectId);
}

/**
 * A command for the Terminal tab to start separately from the shell. A Live UI command carries
 * what the user approved: the folder (runFolder) and directory it may run in,
 * and the Live UI epoch of the yes. Anywhere else, or after a pause or shield
 * since, it doesn't run. Main checks again as it starts it: the directory
 * (resolved, `dir`) and its own pause epoch (`mainPauseEpoch`), which a pause
 * from its menu moves on before the window has even heard of it.
 */
export interface RunSeed {
  command: string;
  nonce: number;
  folder?: string;
  dir?: string;
  epoch?: number;
  mainPauseEpoch?: number;
  /** The approved directory's device and inode, as resolved before the yes. */
  identity?: { dev: number; ino: number };
}

/** Notify the toolbar and sidebar when a command starts. */
function announceRunStart(): void {
  window.dispatchEvent(new Event("klein:run-started"));
}

/**
 * Whether a command started from the Terminal panel is still running in the
 * target's folder, so the toolbar can show it while the panel is closed.
 */
export function useRunActive(target: DirTarget | null): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    setActive(false);
    if (target === null) return;
    let live = true;
    let runId: string | null = null;
    const check = () => {
      window.klein
        .currentRun(target)
        .then((state) => {
          if (!live) return;
          runId = state !== null && state.end === undefined ? state.runId : null;
          setActive(runId !== null);
        })
        .catch(() => undefined);
    };
    check();
    const unsubscribe = window.klein.onRunOutput((event) => {
      if (event.exitCode !== undefined && event.runId === runId) setActive(false);
    });
    window.addEventListener("klein:run-started", check);
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener("klein:run-started", check);
    };
  }, [target]);
  return active;
}

/**
 * The projects with a command from the Terminal panel still running, so their
 * group in the sidebar can show it from any chat.
 */
export function useRunningProjects(): ReadonlySet<string> {
  const [projects, setProjects] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    const check = () => {
      window.klein
        .liveRunProjects()
        .then((ids) => {
          if (!live) return;
          setProjects((current) =>
            ids.length === current.size && ids.every((id) => current.has(id)) ? current : new Set(ids),
          );
        })
        .catch(() => undefined);
    };
    check();
    const unsubscribe = window.klein.onRunOutput((event) => {
      if (event.exitCode !== undefined) check();
    });
    window.addEventListener("klein:run-started", check);
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener("klein:run-started", check);
    };
  }, []);
  return projects;
}

/** "⌘" on a Mac, "Ctrl+" elsewhere, for shortcut hints. */
function modKey(): string {
  return document.body.dataset["platform"] === "darwin" ? "⌘" : "Ctrl+";
}

/** How long a plain success notice ("Committed.") stays up. */
const NOTICE_MS = 6_000;

/** What an action left to say: plain text, or text and a link (a new PR). */
interface Notice {
  text: string;
  link?: { url: string; label: string };
}

/** A discard of `changed` edited files and `fresh` new ones, in words. */
function discardBody(changed: number, fresh: number): string {
  const back =
    changed === 1
      ? "1 changed file goes back to its last committed version"
      : `${changed} changed files go back to their last committed version`;
  const gone = fresh === 1 ? "1 new file is deleted" : `${fresh} new files are deleted`;
  return `${changed === 0 ? gone : fresh === 0 ? back : `${back}, and ${gone}`}. This can't be undone.`;
}

/** What the panel shows in front, or "launcher" when it has nothing open. */
export type SidePanelTab = SurfaceKind | "launcher";

/**
 * The right-hand drawer: tabs for reviewing and shipping what's changed in
 * the chat's folder, running commands there, browsing its files and the web,
 * its checklist, its documents, and the chat's agent desktop. Each chat keeps its
 * own set (panel-surfaces.ts); the frame is PanelShell.
 */
export const SidePanel = memo(function SidePanel({
  panel,
  onPanel,
  target,
  targetLabel,
  worktree,
  executionCwd,
  refreshKey,
  checklist,
  computer,
  documentPane,
  custom,
  terminalCache,
  runSeed,
  liveUiToken,
  onRunSeedUsed,
  onRunCommand,
  noFolder = false,
  resizer,
  sheet = false,
  status,
  onClose,
  onOpenFile,
  onStatus,
}: {
  panel: PanelState;
  onPanel: (action: PanelAction) => void;
  /** Null when the active chat's files aren't on this machine, or it has no folder yet. */
  target: DirTarget | null;
  targetLabel: string;
  worktree: WorktreeInfo | undefined;
  executionCwd?: string | undefined;
  /** Bumped when something (a finished turn, a restore) likely changed the files. */
  refreshKey: number;
  /** Live interactive checklist for the active chat. */
  checklist?: ReactNode;
  /** The Computer pane, when the chat can use the computer. */
  computer: ReactNode;
  /** The document pane (PDFs and HTML beside the chat), when the chat can open them. */
  documentPane?: ReactNode;
  /** Live UI's side-panel widgets, while there are any: a Custom tab. */
  custom?: ReactNode;
  terminalCache?: TerminalCache | undefined;
  /** A command to run as soon as the Terminal tab is open, from `/run <command>`. */
  runSeed: RunSeed | undefined;
  /** Live UI's token now (LiveUiToken), for a seed approved in an earlier epoch. */
  liveUiToken?: LiveUiToken;
  onRunSeedUsed: () => void;
  /** A command typed in the launcher after ">": run it in the Terminal tab. */
  onRunCommand: (command: string) => void;
  /** The chat is local but has no folder picked, which is why `target` is null. */
  noFolder?: boolean;
  /** The handle on the panel's left edge that sets its width. */
  resizer?: React.ReactNode;
  /** A narrow window: the panel lies over the chat as a sheet. */
  sheet?: boolean;
  status: SurfaceStatus;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  /** Each fresh git status the Changes tab reads (null when it fails), so the toolbar's count keeps up. */
  onStatus?: (status: GitStatus | null) => void;
}) {
  // Closed from inside (its X, Escape), focus would drop to nowhere: it goes to the composer.
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (document.activeElement === null || document.activeElement === document.body) focusComposer();
      });
    },
    [],
  );
  const front = activeSurface(panel);
  // Opening Terminal, or switching to it, puts the cursor in the shell;
  // moving to another chat (which rebuilds it) leaves the cursor in that chat.
  const shownKind = useRef<SurfaceKind | null>(null);
  const focusRun = front?.kind === "run" && shownKind.current !== "run";
  useEffect(() => {
    shownKind.current = front?.kind ?? null;
  });
  // The diff and managed job output belong to a folder. Interactive shells belong to individual tabs.
  const folder = target === null ? "" : runFolder(target, worktree, executionCwd);
  const unreachable = noFolder
    ? "Pick a folder for this chat first."
    : "This chat runs on another machine, so its files aren't reachable from here.";

  const available = (surface: Surface): boolean => {
    switch (surface.kind) {
      case "checklist":
        return checklist !== null && checklist !== undefined;
      case "computer":
        return computer !== null && computer !== undefined;
      case "document":
        return documentPane !== null && documentPane !== undefined;
      case "custom":
        return custom !== null && custom !== undefined;
      case "file":
        return target !== null;
      default:
        return true;
    }
  };

  const has = (kind: SurfaceKind) => panel.surfaces.some((surface) => surface.kind === kind);
  const options: LaunchOption[] = [
    {
      key: "review",
      label: "Changes",
      description: "Review, commit and ship",
      icon: <GitCompareArrows size={16} />,
      letter: "C",
      available: target !== null,
      reason: unreachable,
      open: has("review"),
      onSelect: () => onPanel({ type: "show", kind: "review" }),
    },
    {
      key: "run",
      label: "Terminal",
      description: "Run a shell in this folder",
      icon: <Terminal size={16} />,
      letter: "T",
      available: target !== null,
      reason: unreachable,
      open: has("run"),
      onSelect: () => onPanel({ type: "show", kind: "run" }),
    },
    {
      key: "files",
      label: "Files",
      description: "Browse and read the folder",
      icon: <FolderTree size={16} />,
      letter: "F",
      available: target !== null,
      reason: unreachable,
      open: has("files"),
      onSelect: () => onPanel({ type: "show", kind: "files" }),
    },
    {
      key: "browser",
      label: "Browser",
      description: "A web page beside the chat",
      icon: <Globe2 size={16} />,
      letter: "B",
      available: true,
      onSelect: () => onPanel({ type: "open-browser" }),
    },
    {
      key: "checklist",
      label: "Checklist",
      description: "The chat's steps",
      icon: <ListChecks size={16} />,
      letter: "L",
      available: checklist !== null && checklist !== undefined,
      reason: "Workflow runs keep their own steps.",
      open: has("checklist"),
      onSelect: () => onPanel({ type: "show", kind: "checklist" }),
    },
    {
      key: "document",
      label: "Document",
      description: "PDFs and HTML beside the chat",
      icon: <BookOpen size={16} />,
      letter: "D",
      available: documentPane !== null && documentPane !== undefined,
      reason: "Only chats on this computer open documents.",
      open: has("document"),
      onSelect: () => onPanel({ type: "show", kind: "document" }),
    },
    {
      key: "computer",
      label: "Computer",
      description: "Watch the agent's desktop",
      icon: <Monitor size={16} />,
      letter: "M",
      available: computer !== null && computer !== undefined,
      reason: "Shows up once the chat uses the computer.",
      open: has("computer"),
      onSelect: () => onPanel({ type: "show", kind: "computer" }),
    },
    ...(custom !== null && custom !== undefined
      ? [
          {
            key: "custom",
            label: "Custom",
            description: "Widgets Live UI added",
            icon: <Blocks size={16} />,
            letter: "U",
            available: true,
            open: has("custom"),
            onSelect: () => onPanel({ type: "show", kind: "custom" }),
          },
        ]
      : []),
  ];

  const openBrowser = (address: string) => onPanel({ type: "open-browser", url: address });
  const launcher = (variant: "page" | "popover", done?: () => void) => (
    <PanelLauncher
      options={options}
      target={target}
      variant={variant}
      onBrowser={openBrowser}
      onFile={(path) => onPanel({ type: "open-file", path, keep: true })}
      onRun={target === null ? null : onRunCommand}
      {...(done !== undefined ? { onDone: done } : {})}
    />
  );

  const render = (surface: Surface, place: "front" | "stacked"): ReactNode => {
    const needsFolder = surface.kind === "review" || surface.kind === "run" || surface.kind === "files" || surface.kind === "file";
    if (needsFolder && target === null) return <div className="side-empty">{unreachable}</div>;
    switch (surface.kind) {
      case "checklist":
        return checklist;
      case "computer":
        return computer;
      case "document":
        return documentPane;
      case "custom":
        return <div className="live-ui-side-panel">{custom}</div>;
      case "review":
        return (
          <ReviewTab
            key={folder}
            refreshKey={refreshKey}
            target={target!}
            worktree={worktree}
            onOpenFile={onOpenFile}
            onStatus={onStatus}
          />
        );
      case "run":
        return (
          <RunTab
            autoFocus={focusRun && place === "front"}
            folder={folder}
            key={terminalCache?.sessionKey ?? folder}
            terminalCache={terminalCache}
            {...(liveUiToken !== undefined ? { liveUiToken } : {})}
            seed={runSeed}
            target={target!}
            onSeedUsed={onRunSeedUsed}
          />
        );
      case "files":
        return (
          <FilesSurface
            key={folder}
            refreshKey={refreshKey}
            selected={front?.kind === "file" ? front.path : null}
            target={target!}
            onOpen={(path, keep) => onPanel({ type: "open-file", path, keep })}
          />
        );
      case "file":
        return (
          <FileSurface
            key={`${folder}:${surface.path}`}
            path={surface.path}
            refreshKey={refreshKey}
            target={target!}
            onKeep={() => onPanel({ type: "keep", id: surface.id })}
            onOpenInEditor={onOpenFile}
            onOpenLink={openBrowser}
          />
        );
      case "browser":
        return (
          <BrowserSurface
            id={surface.id}
            key={surface.id}
            url={surface.url}
            onMeta={(url, title) => onPanel({ type: "browser-meta", id: surface.id, url, title })}
          />
        );
    }
  };

  return (
    <PanelShell
      available={available}
      launcher={launcher}
      panel={panel}
      render={render}
      resizer={resizer}
      sheet={sheet}
      status={status}
      onClose={onClose}
      onEscape={(event) => {
        // A dialog over the panel (Discard changes?) takes its own Escape.
        if (modalOpen()) return false;
        // Leave partially written messages and active job logs in view.
        const field = event.target as HTMLElement;
        if (field.matches("textarea, input") && (field as HTMLInputElement).value !== "") return false;
        if (event.currentTarget.querySelector('[data-running="true"]') !== null) return false;
        return true;
      }}
      onPanel={onPanel}
      onSurfaceMenu={(surface) => {
        if (surface.kind === "browser") {
          return [
            { label: "Open in your browser", onSelect: () => void window.klein.panelBrowser.act(surface.id, "external") },
            { label: "Duplicate", onSelect: () => onPanel({ type: "open-browser", url: surface.url }) },
          ];
        }
        if (surface.kind === "file") return [{ label: "Open in editor", onSelect: () => onOpenFile(surface.path) }];
        return [];
      }}
    />
  );
});

function ReviewTab({
  target,
  worktree,
  refreshKey,
  onOpenFile,
  onStatus,
}: {
  target: DirTarget;
  worktree: WorktreeInfo | undefined;
  refreshKey: number;
  onOpenFile: (path: string) => void;
  onStatus: ((status: GitStatus | null) => void) | undefined;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [files, setFiles] = useState<FileDiff[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [confirm, setConfirm] = useState<{
    paths: string[];
    /** Rows discarded, and how many of them are new files that go entirely. */
    count: number;
    fresh: number;
    name?: string;
    /** The row is a rename from this path. */
    oldPath?: string;
  } | null>(null);
  const [prOpen, setPrOpen] = useState(false);
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const prToggle = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const refreshedAt = useRef(0);
  // Set synchronously, so a second Ctrl+Enter in the same frame can't start a second commit.
  const busyRef = useRef(false);
  // The parent rebuilds the target object on every render; refresh only follows its value.
  const targetRef = useRef(target);
  targetRef.current = target;
  const worktreeRef = useRef(worktree);
  worktreeRef.current = worktree;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const key = targetKey(target);

  const refresh = useCallback(async () => {
    const run = ++generation.current;
    const current = targetRef.current;
    refreshedAt.current = Date.now();
    setLoading(true);
    try {
      const [nextStatus, diff, nextPreview] = await Promise.all([
        window.klein.gitStatus(current),
        window.klein.gitDiff(current).then(
          (files) => ({ files }),
          (failure: unknown) => ({ failure: message(failure) }),
        ),
        worktreeRef.current !== undefined
          ? window.klein.mergePreview(current).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (run !== generation.current) return;
      setStatus(nextStatus);
      setPreview(nextPreview);
      onStatusRef.current?.(nextStatus);
      if (!nextStatus.isRepo) setFiles([]);
      else if ("files" in diff) setFiles(diff.files);
      // The diff failed but status didn't: list the files without their diffs.
      else setFiles(rowsFromStatus(nextStatus));
      setError(nextStatus.isRepo && "failure" in diff ? `Couldn't read the diff: ${diff.failure}` : null);
    } catch (failure) {
      if (run !== generation.current) return;
      // Nothing from before (a folder since deleted, say) stays up beside the error.
      setStatus(null);
      setPreview(null);
      setFiles([]);
      setError(message(failure));
      onStatusRef.current?.(null);
    } finally {
      if (run === generation.current) setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  // A refresh still in flight when the panel goes (another folder's tab, say)
  // mustn't land, least of all in the toolbar's chip.
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - refreshedAt.current >= FOCUS_REFRESH_GAP_MS) void refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  useEffect(() => {
    if (notice === null || notice.link !== undefined) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Run a git action; a refresh follows either way, so a failure doesn't leave the panel stale. */
  const act = async (label: string, work: () => Promise<string | Notice | void>, changesBranch = false) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(label);
    setError(null);
    setNotice(null);
    let failed: string | null = null;
    try {
      const result = await work();
      if (typeof result === "string" && result) setNotice({ text: result });
      else if (typeof result === "object") setNotice(result);
    } catch (failure) {
      failed = message(failure);
    }
    try {
      await refresh();
    } finally {
      if (failed !== null) setError(failed);
      if (changesBranch) announceGitChange();
      busyRef.current = false;
      setBusy(null);
    }
  };

  if (status !== null && !status.isRepo) {
    return (
      <div className="side-empty">
        {status.gitMissing === true
          ? "Git isn't installed, so Klein can't track changes or checkpoints here. Install git, then reopen the panel."
          : "This folder isn't a git repository. Changes still show under each turn, as the agent reports them."}
      </div>
    );
  }

  if (status === null) {
    return error === null ? (
      <div className="side-empty review-loading">
        <Loader2 className="spin" size={12} />
        Reading changes…
      </div>
    ) : (
      <div className="side-empty review-failed">
        <span role="alert">{error}</span>
        <Button disabled={loading} onClick={() => void refresh()}>
          {loading ? <Loader2 className="spin" size={12} /> : <RefreshCw size={12} />}
          Try again
        </Button>
      </div>
    );
  }

  // A path can be listed twice (a staged deletion and an untracked file after
  // `git rm --cached`); its row is staged or unstaged if either entry is.
  const byPath = new Map<string, GitFile>();
  for (const file of status.files) {
    const seen = byPath.get(file.path);
    byPath.set(
      file.path,
      seen === undefined
        ? file
        : { ...seen, staged: seen.staged || file.staged, unstaged: seen.unstaged || file.unstaged },
    );
  }
  const staged = status.files.filter((file) => file.staged);
  // A row counts as staged only when all of it is; a partly staged set still offers "Stage all".
  const allStaged =
    files.length > 0 &&
    files.every((file) => byPath.get(file.path)?.staged === true && byPath.get(file.path)?.unstaged !== true);
  // Only the row says: an untracked file's row is "added", and a rename's is "renamed".
  const isNew = (file: FileDiff) => file.status === "added";
  // One row reads the same from its own button or from "Discard all".
  const discardRows = (rows: FileDiff[]) => {
    const [only] = rows.length === 1 ? rows : [];
    setConfirm({
      paths: rows.flatMap(pathsOf),
      count: rows.length,
      fresh: rows.filter(isNew).length,
      ...(only !== undefined
        ? { name: only.path, ...(only.oldPath !== undefined ? { oldPath: only.oldPath } : {}) }
        : {}),
    });
  };
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const commitAll = staged.length === 0;
  const onBranch = status.branch !== undefined && status.branch !== "detached";
  // Only when git counted: an upstream deleted on the remote has no count, and a push recreates it.
  const upToDate = status.upstream !== undefined && status.ahead === 0;
  // A first push needs a remote to set the upstream on.
  const noRemote = status.upstream === undefined && status.pushRemote === undefined;
  const canPush = onBranch && !noRemote && !upToDate;
  const pushTitle = !onBranch
    ? "Check out a branch to push"
    : status.hasRemote === false
      ? "This repository has no remote to push to"
      : noRemote
        ? "There are several remotes and none is named origin; set remote.pushDefault to pick one"
        : upToDate
          ? `Nothing to push: ${status.upstream} has every commit`
          : status.upstream === undefined
            ? `Push and set the upstream to ${status.pushRemote}`
            : status.upstreamGone === true
              ? `${status.upstream} was deleted on the remote; pushing creates it again`
              : `Push to ${status.upstream}`;
  // A PR from the default branch has nowhere to go; without the remote's word, guess by name.
  const onDefault =
    status.defaultBranch !== undefined
      ? status.branch === status.defaultBranch
      : status.branch === "main" || status.branch === "master";
  const canPr = status.canCreatePr && onBranch && !onDefault && !noRemote;
  const shown = files.length > MAX_ROWS ? files.slice(0, MAX_ROWS) : files;
  const bulk = files.length > MAX_ROWS ? bulkFolder(files) : undefined;

  const commitNow = () =>
    void act(
      "commit",
      async () => {
        await window.klein.gitCommit(target, commitMessage, commitAll);
        setCommitMessage("");
        return "Committed.";
      },
      true,
    );

  const closePr = (clear: boolean) => {
    setPrOpen(false);
    // The focused field goes with the form; hand focus back to its toggle.
    prToggle.current?.focus();
    if (clear) {
      setPrTitle("");
      setPrBody("");
    }
  };

  // Push and Create PR: in the commit row when there's something to commit, else a row of their own.
  const ship = (
    <>
      <Button
        disabled={busy !== null || !canPush}
        onClick={() => void act("push", async () => `Pushed ${await window.klein.gitPush(target)}.`, true)}
        title={pushTitle}
      >
        {busy === "push" ? <Loader2 className="spin" size={12} /> : <Upload size={12} />}
        Push
      </Button>
      {canPr && (
        <Button
          aria-expanded={prOpen}
          ref={prToggle}
          disabled={busy !== null}
          onClick={() => setPrOpen((open) => !open)}
        >
          <GitPullRequest size={12} />
          Create PR
        </Button>
      )}
    </>
  );

  return (
    <div className="review">
      <div className="review-branch">
        <GitBranch size={14} />
        <span className="review-branch-name">{status.branch ?? "…"}</span>
        {status.upstream !== undefined && (
          <span
            className="review-sync"
            title={status.upstreamGone === true ? `Tracking ${status.upstream}, which was deleted on the remote` : `Tracking ${status.upstream}`}
          >
            {(status.ahead ?? 0) > 0 && (
              <span>
                <ArrowUp size={12} />
                {status.ahead}
              </span>
            )}
            {(status.behind ?? 0) > 0 && (
              <span>
                <ArrowDown size={12} />
                {status.behind}
              </span>
            )}
          </span>
        )}
        <span className="review-spacer" />
        {(loading || busy !== null) && <Loader2 className="spin" size={12} />}
        <IconButton aria-label="Refresh" onClick={() => void refresh()} title="Refresh">
          <RefreshCw size={14} />
        </IconButton>
        <IconButton
          aria-label="Open in editor"
          onClick={() => void window.klein.openInEditor(target).catch((failure: unknown) => setError(message(failure)))}
          title="Open in editor"
        >
          <ExternalLink size={14} />
        </IconButton>
      </div>

      {worktree !== undefined && (target.chatId !== undefined || target.workflowId !== undefined) && (
        preview !== null ? (
          <MergeCard
            busy={busy === "merge"}
            canAsk={target.chatId !== undefined}
            preview={preview}
            onMerge={() => void act("merge", () => window.klein.mergeWorktree(target), true)}
          />
        ) : loading ? (
          <div className="merge-card merge-card-quiet">
            <p className="merge-status" data-tone="quiet">
              <Loader2 className="spin" size={12} />
              Reading the branch…
            </p>
          </div>
        ) : (
          <div className="review-worktree">
            <span>
              Worktree on <code>{worktree.branch}</code>, cut from <code>{worktree.base}</code>
            </span>
            <Button
              disabled={busy !== null}
              onClick={() => void act("merge", () => window.klein.mergeWorktree(target), true)}
              title={`Merge ${worktree.branch} into ${worktree.base} in the project folder`}
            >
              {busy === "merge" ? <Loader2 className="spin" size={12} /> : <GitMerge size={12} />}
              Merge into {worktree.base}
            </Button>
          </div>
        )
      )}

      {error !== null && (
        <div className="review-error" role="alert">
          <span>{error}</span>
          <IconButton size="xs" aria-label="Dismiss" onClick={() => setError(null)} title="Dismiss">
            <X size={12} />
          </IconButton>
        </div>
      )}
      {notice !== null && (
        <div className="review-notice" role="status">
          {notice.text}
          {notice.link !== undefined && (
            <>
              {" "}
              <a href={notice.link.url} rel="noreferrer" target="_blank" title={notice.link.url}>
                {notice.link.label}
              </a>
            </>
          )}
        </div>
      )}

      <div className="review-summary">
        <span role="status">
          {files.length === 0 ? "No changes" : `${files.length} changed ${files.length === 1 ? "file" : "files"}`}
        </span>
        <DiffStat additions={additions} deletions={deletions} />
        <span className="review-spacer" />
        {files.length > 0 && (
          <>
            <Button
              size="sm"
              variant="link"
              disabled={busy !== null}
              onClick={() => void act("stage", () => window.klein.gitStage(target, files.flatMap(pathsOf), !allStaged))}
            >
              {allStaged ? "Unstage all" : "Stage all"}
            </Button>
            <Button
              size="sm"
              variant="danger-ghost"
              disabled={busy !== null}
              onClick={() => discardRows(files)}
            >
              Discard all
            </Button>
          </>
        )}
      </div>

      {files.length > 0 && (
        <div className="review-files">
          {shown.map((file) => {
            const entry = byPath.get(file.path);
            const isStaged = entry?.staged === true && entry.unstaged !== true;
            const partly = entry?.staged === true && entry.unstaged === true;
            return (
              <FileDiffRow
                actions={
                  <>
                    <label className="stage-toggle">
                      <Checkbox
                        aria-label={isStaged ? `Unstage ${file.path}` : `Stage ${file.path}`}
                        checked={isStaged}
                        disabled={busy !== null}
                        indeterminate={partly}
                        onChange={() => void act("stage", () => window.klein.gitStage(target, pathsOf(file), !isStaged))}
                        title={isStaged ? "Staged — click to unstage" : partly ? "Partly staged — click to stage the rest" : "Stage"}
                      />
                    </label>
                    <IconButton
                      danger
                      size="xs"
                      aria-label={`Discard ${file.path}`}
                      disabled={busy !== null}
                      onClick={() => discardRows([file])}
                      title="Discard changes"
                    >
                      <Trash2 size={12} />
                    </IconButton>
                  </>
                }
                file={file}
                key={file.path}
                onOpenFile={onOpenFile}
              />
            );
          })}
          {shown.length < files.length && (
            <div className="review-more">
              {files.length - shown.length} more {files.length - shown.length === 1 ? "file" : "files"} not listed
              {bulk !== undefined ? `, mostly in ${bulk}/. Should it be in .gitignore?` : "."}
            </div>
          )}
        </div>
      )}

      {files.length > 0 ? (
        <div className="review-commit">
          <TextArea
            aria-label={commitAll ? "Commit message for all changes" : "Commit message for staged changes"}
            className="review-message"
            placeholder={commitAll ? "Commit message (commits all changes)" : `Commit message (commits ${staged.length} staged file${staged.length === 1 ? "" : "s"})`}
            rows={3}
            value={commitMessage}
            onChange={(event) => setCommitMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (busy === null && commitMessage.trim()) commitNow();
              }
            }}
          />
          <div className="review-commit-actions">
            <span className="review-hint">{modKey()}Enter to commit</span>
            {ship}
            <Button
              variant="primary"
              disabled={busy !== null || !commitMessage.trim()}
              onClick={commitNow}
            >
              {busy === "commit" ? <Loader2 className="spin" size={12} /> : <Check size={12} />}
              {commitAll ? "Commit all" : "Commit staged"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="review-ship">{ship}</div>
      )}
      {prOpen && canPr && (
        <div
          className="review-pr"
          onKeyDown={(event) => {
            if (event.key === "Escape" && busy !== "pr") {
              event.preventDefault();
              event.stopPropagation();
              closePr(false);
            }
          }}
        >
          <TextField
            autoFocus
            aria-label="Pull request title"
            placeholder="Pull request title"
            value={prTitle}
            onChange={(event) => setPrTitle(event.target.value)}
          />
          <TextArea
            aria-label="Pull request description"
            placeholder="Description"
            rows={4}
            value={prBody}
            onChange={(event) => setPrBody(event.target.value)}
          />
          <div className="review-commit-actions">
            <span className="review-hint">Pushes the branch first if it needs it.</span>
            <Button disabled={busy === "pr"} onClick={() => closePr(true)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null || !prTitle.trim()}
              onClick={() =>
                void act(
                  "pr",
                  async () => {
                    if (status.upstream === undefined || status.ahead === undefined || status.ahead > 0) {
                      await window.klein.gitPush(target);
                    }
                    const pr = await window.klein.gitCreatePr(target, prTitle, prBody);
                    closePr(true);
                    const label = /\/pull\/(\d+)/.exec(pr.url)?.[1];
                    return {
                      text: pr.existed ? "This branch already has an open" : "Opened",
                      link: { url: pr.url, label: label !== undefined ? `pull request #${label}` : "pull request" },
                    };
                  },
                  true,
                )
              }
            >
              {busy === "pr" ? <Loader2 className="spin" size={12} /> : <GitPullRequest size={12} />}
              Create pull request
            </Button>
          </div>
        </div>
      )}

      {confirm !== null && (
        <ConfirmDialog
          body={
            confirm.count === 1 && confirm.oldPath !== undefined
              ? `The rename of ${confirm.oldPath} to ${confirm.name} is undone: ${confirm.oldPath} comes back and ${confirm.name} goes. This can't be undone.`
              : confirm.count === 1
                ? confirm.fresh === 1
                  ? `${confirm.name} is a new file, so it's deleted. This can't be undone.`
                  : `${confirm.name} goes back to its last committed version. This can't be undone.`
                : discardBody(confirm.count - confirm.fresh, confirm.fresh)
          }
          confirmLabel="Discard"
          danger
          title="Discard changes?"
          onClose={() => setConfirm(null)}
          onConfirm={() => void act("discard", () => window.klein.gitDiscard(target, confirm.paths))}
        />
      )}
    </div>
  );
}

const MAX_OUTPUT = 400_000;
/** A run's output on screen, and how many lines have been trimmed off its front. */
interface RunText {
  text: string;
  dropped: number;
}

const NO_OUTPUT: RunText = { text: "", dropped: 0 };

/** Add `chunk`, keeping the newest part cut at a line start like main's buffer. */
function appendOutput(current: RunText, chunk: string): RunText {
  const text = current.text + chunk;
  if (text.length <= MAX_OUTPUT) return { text, dropped: current.dropped };
  const cut = text.length - MAX_OUTPUT;
  const line = text.indexOf("\n", cut);
  const from = line === -1 ? cut : line + 1;
  let dropped = current.dropped;
  for (let at = text.indexOf("\n"); at !== -1 && at < from; at = text.indexOf("\n", at + 1)) dropped++;
  return { text: text.slice(from), dropped };
}

/** Lines per block of output: a new chunk re-parses and re-renders only the last block. */
const BLOCK_LINES = 200;

interface OutputBlock {
  /** Counted from the run's first line, so trimming the front doesn't renumber the rest. */
  index: number;
  text: string;
  /** The style the output before it left in effect. */
  start: AnsiStyle;
  segments: AnsiSegment[];
  /** The style it leaves in effect for the next block. */
  style: AnsiStyle;
}

function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
  return a.color === b.color && a.bold === b.bold && a.dim === b.dim;
}

/**
 * Output cut into blocks of BLOCK_LINES lines, reusing each of `previous`
 * whose text and starting style are unchanged, so a long colored log isn't
 * parsed and rendered again in full on every chunk.
 */
function outputBlocks(output: RunText, previous: ReadonlyMap<number, OutputBlock>): Map<number, OutputBlock> {
  const blocks = new Map<number, OutputBlock>();
  const { text } = output;
  let line = output.dropped;
  let from = 0;
  let style: AnsiStyle = {};
  while (from < text.length) {
    const index = Math.floor(line / BLOCK_LINES);
    let to = from;
    while (line < (index + 1) * BLOCK_LINES) {
      const next = text.indexOf("\n", to);
      if (next === -1) {
        to = text.length;
        break;
      }
      to = next + 1;
      line++;
    }
    const piece = text.slice(from, to);
    const known = previous.get(index);
    const block =
      known !== undefined && known.text === piece && sameStyle(known.start, style)
        ? known
        : { index, text: piece, start: style, ...parseAnsi(piece, style) };
    blocks.set(index, block);
    style = block.style;
    from = to;
  }
  return blocks;
}

/**
 * One block of output; memoized, so only blocks whose text changed render
 * again. Each is its own box, so the browser lays out only those too.
 */
const RunBlock = memo(function RunBlock({ segments }: { segments: AnsiSegment[] }) {
  return (
    <span className="run-block">
      {segments.map((segment, index) =>
        segment.color === undefined && !segment.bold && !segment.dim ? (
          segment.text
        ) : (
          <span
            className="run-styled"
            data-bold={segment.bold ? "true" : undefined}
            data-color={segment.color}
            data-dim={segment.dim ? "true" : undefined}
            key={index}
          >
            {segment.text}
          </span>
        ),
      )}
    </span>
  );
});

/** The closing line of a run's output, and how it reads: a plain exit, a Stop, or a failure. */
function endLine(end: RunEnd): { text: string; tone: "ok" | "stopped" | "failed" } {
  if (end.failed) return { text: "[failed to start]", tone: "failed" };
  if (end.stopped) return { text: "[stopped]", tone: "stopped" };
  if (end.exitCode === null) return { text: `[killed by ${end.signal ?? "a signal"}]`, tone: "failed" };
  return { text: `[exited with ${end.exitCode}]`, tone: end.exitCode === 0 ? "ok" : "failed" };
}

/** Output within this many pixels of the bottom counts as following along. */
const PINNED_SLACK = 24;

/**
 * Commands run in main and outlive this panel: closing it, switching to
 * Changes or to another chat leaves a dev server running, and coming back
 * picks up its output. Only Stop (or quitting) ends one.
 */
function RunTab({
  target,
  folder,
  liveUiToken,
  autoFocus,
  terminalCache,
  seed,
  onSeedUsed,
}: {
  target: DirTarget;
  /** runFolder of the target: what a seed's approval was for. */
  folder: string;
  liveUiToken?: LiveUiToken;
  /** Opened just now, rather than rebuilt for another chat. */
  autoFocus: boolean;
  terminalCache: TerminalCache | undefined;
  seed: RunSeed | undefined;
  onSeedUsed: () => void;
}) {
  const initiallyFocused = useRef(autoFocus);
  const [buffer, setBuffer] = useState<RunText>(NO_OUTPUT);
  const output = buffer.text;
  /** The run on screen, live or finished. */
  const [runId, setRunId] = useState<string | null>(null);
  const [end, setEnd] = useState<RunEnd | undefined>(undefined);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const outputRef = useRef<HTMLPreElement>(null);
  const runRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  /** Whether the output follows new lines; read before they land, so a big chunk doesn't unpin it. */
  const pinnedRef = useRef(true);
  const running = runId !== null && end === undefined;

  useEffect(() => {
    const unsubscribe = window.klein.onRunOutput((event) => {
      if (event.runId !== runRef.current) return;
      if (event.chunk !== undefined) {
        const chunk = event.chunk;
        setBuffer((current) => appendOutput(current, chunk));
      }
      if (event.exitCode !== undefined) {
        const { runId: _runId, chunk: _chunk, ...ended } = event;
        setEnd({ ...ended, exitCode: event.exitCode });
        setStopping(false);
      }
    });
    // Pick up what's already running (or last ran) here.
    let live = true;
    const pickUp = () => {
      window.klein
        .currentRun(target)
        .then((state) => {
          if (!live || state === null || runRef.current !== null || startingRef.current) return;
          runRef.current = state.runId;
          setRunId(state.runId);
          setBuffer(appendOutput(NO_OUTPUT, `$ ${state.command}\n${state.output}`));
          setEnd(state.end);
          setStopping(state.stopping);
        })
        .catch(() => undefined);
    };
    pickUp();
    // Klein started one itself (a new worktree's setup): show it if nothing is on screen.
    window.addEventListener("klein:run-started", pickUp);
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener("klein:run-started", pickUp);
    };
    // Once per mount: the panel is keyed by folder, so its target's folder never changes.
  }, []);

  useLayoutEffect(() => {
    const element = outputRef.current;
    if (element && pinnedRef.current) element.scrollTop = element.scrollHeight;
  }, [output, end]);

  const blocksRef = useRef<ReadonlyMap<number, OutputBlock>>(new Map());
  const blocks = useMemo(() => (blocksRef.current = outputBlocks(buffer, blocksRef.current)), [buffer]);

  /**
   * Runs a line. An approved seed's `expectedDir`, `mainPauseEpoch` and
   * `identity` make main refuse any other (resolved) directory, another folder
   * swapped in under that path, or a pause since the yes.
   */
  const start = async (
    line: string,
    expectedDir?: string,
    mainPauseEpoch?: number,
    identity?: { dev: number; ino: number },
  ) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (runRef.current !== null && end === undefined) {
      setError("A command is already running. Stop it first.");
      return;
    }
    if (startingRef.current) return;
    startingRef.current = true;
    pinnedRef.current = true;
    setBuffer({ text: `$ ${trimmed}\n`, dropped: 0 });
    setEnd(undefined);
    setError(null);
    runRef.current = null;
    setRunId(null);
    try {
      const id = await window.klein.runCommand(target, trimmed, expectedDir, mainPauseEpoch, identity);
      runRef.current = id;
      setRunId(id);
      announceRunStart();
    } catch (failure) {
      setBuffer(NO_OUTPUT);
      setError(message(failure));
    } finally {
      startingRef.current = false;
    }
  };

  const stop = () => {
    if (runId === null) return;
    setStopping(true);
    void window.klein.killRun(runId);
  };

  const clear = () => {
    if (runId !== null) void window.klein.clearRun(runId);
    runRef.current = null;
    setRunId(null);
    setBuffer(NO_OUTPUT);
    setEnd(undefined);
    setError(null);
  };

  // Keep automated commands on the verified job path. A shell may be
  // waiting for a password or running a program in a different directory.
  useEffect(() => {
    if (seed === undefined) return;
    onSeedUsed();
    // Approved for another folder (the chat on screen changed before this tab drew): it doesn't run here.
    if (seed.folder !== undefined && seed.folder !== folder) {
      setError("That command was approved for another folder, so it didn't run here.");
      return;
    }
    // Custom UI was paused, or Klein asked something, between the yes and now: the yes is spent.
    if (seed.epoch !== undefined && (liveUiToken === undefined || liveUiToken() !== seed.epoch)) {
      setError("Custom UI was paused before that command started, so it didn't run.");
      return;
    }
    void start(seed.command, seed.dir, seed.mainPauseEpoch, seed.identity);
  }, [seed?.nonce]);

  const ended = end !== undefined ? endLine(end) : undefined;
  return (
    <div className="run" data-running={runId !== null}>
      {terminalCache && (
        <Suspense fallback={<div className="side-empty">Opening terminal…</div>}>
          <PanelTerminal target={target} cache={terminalCache} autoFocus={initiallyFocused.current} onError={setError} />
        </Suspense>
      )}
      {error !== null && (
        <div className="review-error" role="alert">
          <span>{error}</span>
          <IconButton size="xs" aria-label="Dismiss" onClick={() => setError(null)} title="Dismiss">
            <X size={12} />
          </IconButton>
        </div>
      )}
      {output !== "" && (
        <pre
          className="run-output"
          ref={outputRef}
          onScroll={(event) => {
            const element = event.currentTarget;
            pinnedRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < PINNED_SLACK;
          }}
        >
          {[...blocks.values()].map((block) => (
            <RunBlock key={block.index} segments={block.segments} />
          ))}
          {ended !== undefined && (
            <span className="run-exit" data-tone={ended.tone}>
              {ended.text}
            </span>
          )}
        </pre>
      )}
      {output !== "" && (
        <div className="run-foot">
          {running ? (
            <Button size="sm" onClick={stop}>
              <Square size={12} />{stopping ? "Force stop" : "Stop"}
            </Button>
          ) : runId !== null ? (
            <Button size="sm" variant="link" onClick={clear}>Clear output</Button>
          ) : <Loader2 className="spin" size={12} />}
        </div>
      )}
    </div>
  );
}
