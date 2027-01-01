// What a chat stands on: its folder, branch, changes, files, agents and limits, and
// the button that pins them (aside-host.ts). While they are pinned, the checklist and
// running agents join them from their own parts (thread/checklist-dock.tsx,
// thread/dock.tsx); until then those stay over the composer.

import { memo, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bot, CodeXml, FileDiff as ChangesIcon, FileText, Folder, Gauge, GitBranch, GitPullRequest, PanelCard, PanelCardPinned, Terminal, Timer } from "../icons/index.js";
import type { BranchInfo, DirTarget, FileDiff, GitStatus, MergePreview, PrState } from "../../shared/ipc.js";
import { listAgents, SHOW_AGENT_EVENT, sortAgents, withoutWorkflowAgents, type AgentEntry, type ShowAgentDetail } from "../agents.js";
import { chatFiles } from "../chat-files.js";
import { resetLabel, usageLevel, usageRows, windowName } from "../composer-extras.js";
import { IconButton, ItemButton } from "../controls.js";
import { DiffStat } from "../diff.js";
import { subagentLabel } from "../items.js";
import { actionIcon, type ActionIcon } from "../menu-icons.js";
import { MergeCard } from "../merge-card.js";
import { RemoteJobs } from "../remote-job.js";
import { onStartPage, type Tab } from "../state.js";
import { groupTimeline, splitTurns } from "../workgroups.js";
import { AsideHost, type ContextCard } from "./aside-host.js";
import { agentMeta, useSecondClock } from "./thread/meta.js";

export interface ChatAction {
  label: string;
  icon: ActionIcon;
  hint?: string;
  /** Docked, the context lists this itself. */
  shownDocked?: boolean;
  run: () => void;
}

interface Props {
  tab: Tab;
  git: GitStatus | null;
  actions?: readonly ChatAction[];
  /** The chat's folder, for its diff and PR; null where neither can be read. */
  target: DirTarget | null;
  /** Bumped when git may have changed (a commit from Review, say). */
  refreshKey: number;
  onReview: () => void;
  /** Without a path, the chat's folder in the editor. */
  onOpenFile: (path?: string) => void;
  /** "Open in Cursor", where the folder can be opened. */
  openInEditor?: string;
  /** The folder the chat works in. */
  folder?: string;
}

/** The latest few files and agents; the rest are a click away. */
const LISTED = 4;
const LEVEL_TONES = { low: undefined, mid: "warning", high: "error" } as const;

const home = (path: string) => path.replace(/^(\/home|\/Users)\/[^/]+/, "~");
/** A folder by its end, which is the part that tells it from others. */
const shortFolder = (path: string) => (path.length <= 30 ? path : `…/${path.split(/[\\/]/).slice(-2).join("/")}`);
const PR_WORDS: Record<PrState, string> = {
  none: "", open: "open", pending: "checks running", failing: "checks failing", merged: "merged", closed: "closed",
};
const compact = (n: number) => n.toLocaleString("en", { notation: "compact", maximumFractionDigits: 1 });
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Reads something about a folder now, whenever git changes under it, and when `key` does. */
function useGitRead<T>(read: ((target: DirTarget) => Promise<T>) | undefined, target: DirTarget | null, key: string): T | null {
  const [value, setValue] = useState<T | null>(null);
  const where = target === null ? "" : JSON.stringify(target);
  const latest = useRef({ read, target });
  latest.current = { read, target };
  const enabled = read !== undefined;
  useEffect(() => setValue(null), [where]);
  useEffect(() => {
    const { read, target } = latest.current;
    if (!read || target === null) return undefined;
    let live = true;
    const load = () => read(target).then((next) => live && setValue(next), () => live && setValue(null));
    void load();
    window.addEventListener("klein:git-changed", load);
    return () => {
      live = false;
      window.removeEventListener("klein:git-changed", load);
    };
  }, [enabled, where, key]);
  return value;
}

/** Where the branch stands, in a word or two. */
function shortStanding(git: GitStatus): string {
  if (git.upstreamGone === true) return "Upstream gone";
  if (git.upstream === undefined) return git.hasRemote === true ? "Not pushed" : "";
  return [(git.ahead ?? 0) > 0 && `↑${git.ahead}`, (git.behind ?? 0) > 0 && `↓${git.behind}`].filter(Boolean).join(" ") || "Up to date";
}

/** The same in a sentence. */
function standing(git: GitStatus): string {
  if (git.upstreamGone === true) return "Upstream branch deleted";
  if (git.upstream === undefined) return git.hasRemote === true ? "Not pushed yet" : "No remote";
  const parts = [
    (git.ahead ?? 0) > 0 && `${count(git.ahead!, "commit")} to push`,
    (git.behind ?? 0) > 0 && `${git.behind} to pull`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : `Up to date with ${git.upstream}`;
}

/** How much is left to work with: the context window, opening into its tokens, then the plan's limits. */
function Limits({ tab }: { tab: Tab }) {
  const [open, setOpen] = useState(false);
  const usage = tab.handoff ? undefined : tab.usage;
  const used = usage?.contextUsed;
  const share = used !== undefined && usage?.contextWindow ? Math.min(1, used / usage.contextWindow) : undefined;
  const limits = (tab.limits ?? []).filter((limit) => limit.usedPercent !== undefined);
  const parts = usageRows(usage);
  if (parts.length === 0 && limits.length === 0) return null;
  return (
    <div className="context-group context-limits">
      {parts.length > 0 && (
        <ItemButton kind="disclosure" aria-expanded={open} className="context-row context-usage" onClick={() => setOpen(!open)}>
          <Gauge size={14} />
          <span className="context-name">{used !== undefined ? "Context used" : "Tokens used"}</span>
          <span className="context-value" data-tone={share !== undefined ? LEVEL_TONES[usageLevel(share)] : undefined}>
            {share !== undefined ? `${Math.round(share * 100)}%` : compact(used ?? (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0))}
          </span>
        </ItemButton>
      )}
      {open && parts.map(([label, value]) => (
        <div className="context-row context-part" key={label}>
          <span className="context-name">{label === "Context" ? "Tokens" : label}</span>
          <span className="context-value">{value}</span>
        </div>
      ))}
      {limits.map((limit) => {
        const resets = resetLabel(limit);
        return (
          <ItemButton kind="row" className="context-row" key={limit.name} title={[windowName(limit), resets, "All agents’ usage"].filter(Boolean).join("\n")} onClick={() => window.dispatchEvent(new Event("klein:usage"))}>
            <Timer size={14} />
            <span className="context-name">{windowName(limit)}{resets !== undefined && <span className="context-dir">{resets.replace(/^resets in (.+)$/, "$1 left")}</span>}</span>
            <span className="context-value" data-tone={LEVEL_TONES[usageLevel(limit.usedPercent! / 100)]}>{Math.round(limit.usedPercent!)}%</span>
          </ItemButton>
        );
      })}
    </div>
  );
}

function Agent({ entry, now, onShow }: { entry: AgentEntry; now: number; onShow: (entry: AgentEntry) => void }) {
  const { item } = entry;
  const parts = agentMeta(item, now);
  return (
    <ItemButton
      kind="row"
      className="context-row"
      data-status={item.status}
      aria-description={item.status === "running" ? "Running" : item.status === "success" ? "Completed" : undefined}
      title={[item.task, entry.parent && `Started by ${subagentLabel(entry.parent)}`, parts.join(", ")].filter(Boolean).join("\n")}
      onClick={() => onShow(entry)}
    >
      {item.agentKind === "shell" ? <Terminal size={14} /> : <Bot size={14} />}
      <span className="context-name">{item.task || subagentLabel(item)}</span>
      <span className="context-value">{item.status === "error" ? "Failed" : item.status === "canceled" ? "Stopped" : parts.at(-1)}</span>
    </ItemButton>
  );
}

/** The first few of a list, and a row that opens the rest. */
function useFew<T>(all: readonly T[]) {
  const [open, setOpen] = useState(false);
  return {
    few: open ? all : all.slice(0, LISTED),
    more: all.length > LISTED && (
      <ItemButton kind="row" className="context-row context-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Show fewer" : `${all.length - LISTED} more`}
      </ItemButton>
    ),
  };
}

function Agents({ title, entries, onShow }: { title: string; entries: readonly AgentEntry[]; onShow: (entry: AgentEntry) => void }) {
  const now = useSecondClock(entries.some((entry) => entry.item.status === "running"));
  const { few, more } = useFew(entries);
  if (entries.length === 0) return null;
  return (
    <div className="context-group">
      <div className="context-head">{title}</div>
      {few.map((entry) => <Agent entry={entry} key={entry.item.id} now={now} onShow={onShow} />)}
      {more}
    </div>
  );
}

function Facts({ tab, git, target, refreshKey, actions = [], context, folder, openInEditor, onReview, onOpenFile }: Props & { context: ContextCard }) {
  const { docked, done } = context;
  const key = `${refreshKey}/${tab.running}`;
  const diff = useGitRead<FileDiff[]>(window.klein.gitDiff, target, key);
  const branch = useGitRead<BranchInfo | null>(window.klein.gitBranch, target, key);
  const merge = useGitRead<MergePreview | null>(tab.worktree ? window.klein.mergePreview : undefined, target, key);
  // The reply being written comes first.
  const items = useDeferredValue(tab.items);
  const agents = useMemo(() => sortAgents(withoutWorkflowAgents(listAgents(splitTurns(groupTimeline(items), tab.running)))), [items, tab.running]);
  const files = useMemo(() => chatFiles(items), [items]);
  const { few: fewFiles, more: moreFiles } = useFew(files);
  const [filesOpen, setFilesOpen] = useState(true);
  const [checksOpen, setChecksOpen] = useState(false);
  const EditorIcon = (openInEditor !== undefined ? actionIcon(openInEditor) : undefined) ?? CodeXml;
  // The home folder is what a chat without a project has, and the bar says that.
  const place = folder !== undefined && home(folder) !== "~" ? home(folder) : undefined;
  const show = (entry: AgentEntry) => {
    done();
    const detail: ShowAgentDetail = { tabId: tab.id, agentId: entry.item.id };
    window.dispatchEvent(new CustomEvent(SHOW_AGENT_EVENT, { detail }));
  };
  const review = () => { done(); onReview(); };
  const name = git?.branch ?? branch?.branch ?? "Detached HEAD";
  const pr = branch !== null && branch.pr !== "none" ? branch : undefined;
  const checks = pr?.checks ?? [];
  const changed = git?.isRepo ? new Set(git.files.map((file) => file.path)).size : 0;
  const additions = diff?.reduce((sum, file) => sum + file.additions, 0) ?? 0;
  const deletions = diff?.reduce((sum, file) => sum + file.deletions, 0) ?? 0;
  const prRow = pr !== undefined && (
    <>
      <GitPullRequest size={14} />
      <span className="context-name">PR{pr.prNumber !== undefined ? ` #${pr.prNumber}` : ""}</span>
      <span className="context-value">{PR_WORDS[pr.pr]}</span>
    </>
  );
  return (
    <>
      {(place !== undefined || git?.isRepo === true) && (
        <div className="context-group context-git">
          {place !== undefined && (
            <div className="context-row context-place" title={folder}>
              <Folder size={14} />
              <span className="context-name">{shortFolder(place)}</span>
              {tab.worktree && <span className="context-value">Worktree</span>}
            </div>
          )}
          {git?.isRepo === true && (
            <>
              <ItemButton kind="row" className="context-row context-branch" title={`${name}\n${standing(git)}`} aria-description={`Branch, ${standing(git)}`} onClick={review}>
                <GitBranch size={14} />
                <span className="context-name">{name}</span>
                <span className="context-value">{shortStanding(git)}</span>
              </ItemButton>
              {pr !== undefined && (checks.length > 0
                ? <ItemButton kind="disclosure" aria-expanded={checksOpen} className="context-row" data-pr={pr.pr} onClick={() => setChecksOpen(!checksOpen)}>{prRow}</ItemButton>
                : <div className="context-row" data-pr={pr.pr}>{prRow}</div>)}
              {checksOpen && checks.map((check) => (
                <div className="context-row context-part" data-state={check.state} key={check.name}>
                  <span className="context-name">{check.name}</span>
                  <span className="context-value">{check.state === "pending" ? "running" : check.state}</span>
                </div>
              ))}
              {merge !== null && <MergeCard compact preview={merge} />}
              <ItemButton kind="row" className="context-row" aria-description="Uncommitted changes" onClick={review}>
                <ChangesIcon size={14} />
                <span className="context-name">{changed === 0 ? "No changes" : `${count(changed, "file")} changed`}</span>
                {diff !== null && changed > 0 && <DiffStat additions={additions} deletions={deletions} />}
              </ItemButton>
            </>
          )}
          {place !== undefined && openInEditor !== undefined && (
            <ItemButton kind="row" className="context-row context-open" onClick={() => { done(); onOpenFile(); }} title={`${openInEditor}\n${folder}`}>
              <EditorIcon size={14} />
              <span className="context-name">{openInEditor}</span>
            </ItemButton>
          )}
        </div>
      )}
      {files.length > 0 && (
        <div className="context-group context-files">
          <ItemButton kind="disclosure" aria-expanded={filesOpen} className="context-row" onClick={() => setFilesOpen(!filesOpen)}>
            <FileText size={14} />
            <span className="context-name">Files in this chat</span>
            <span className="context-value">{files.length}</span>
          </ItemButton>
          {filesOpen && fewFiles.map((file) => (
            <ItemButton
              kind="row"
              className="context-row context-file"
              data-status={file.status}
              disabled={file.status === "deleted"}
              key={file.path}
              onClick={() => { done(); onOpenFile(file.path); }}
              title={file.status === "deleted" ? `${file.path} (deleted)` : `Open ${file.path}`}
            >
              <span className="context-name">
                {file.path.slice(file.path.lastIndexOf("/") + 1)}
                {file.path.includes("/") && <span className="context-dir">{file.path.slice(0, file.path.lastIndexOf("/"))}</span>}
              </span>
              {file.status === "deleted" ? <span className="context-value">Deleted</span> : <DiffStat additions={file.additions} deletions={file.deletions} />}
            </ItemButton>
          ))}
          {filesOpen && moreFiles}
        </div>
      )}
      <Limits tab={tab} />
      {/* Docked, the running ones put themselves here. */}
      {!docked && <Agents title="Agents" entries={agents.filter((entry) => entry.item.agentKind !== "shell")} onShow={show} />}
      {!docked && <Agents title="Commands" entries={agents.filter((entry) => entry.item.agentKind === "shell")} onShow={show} />}
      <RemoteJobs chatId={tab.chatId} onOpen={done} />
      <Actions actions={docked ? actions.filter((action) => action.shownDocked !== true) : actions} done={done} />
    </>
  );
}

function Actions({ actions, done }: { actions: readonly ChatAction[]; done: () => void }) {
  if (actions.length === 0) return null;
  return (
    <div className="context-group context-actions">
      {actions.map(({ label, icon: Icon, hint, run }) => (
        <ItemButton kind="row" className="context-row context-action" key={label} onClick={() => { done(); run(); }}>
          <Icon size={14} />
          <span className="context-name">{label}</span>
          {hint && <span className="context-value">{hint}</span>}
        </ItemButton>
      ))}
    </div>
  );
}

export const ContextButton = memo(function ContextButton(props: Props) {
  const { tab, actions = [] } = props;
  const context = useContext(AsideHost);
  const { host, shown, docked, canDock } = context;
  // Reading a chat's files and agents takes time in a long one: only while it can be seen, and until it has faded.
  const [drawn, setDrawn] = useState(shown);
  useEffect(() => {
    if (shown) {
      setDrawn(true);
      return undefined;
    }
    const timer = setTimeout(() => setDrawn(false), 280);
    return () => clearTimeout(timer);
  }, [shown]);
  const chat = !onStartPage(tab);
  const label = canDock ? (docked ? "Unpin context" : "Pin context") : "Context";
  return (
    <>
      <IconButton
        {...(canDock ? { "aria-pressed": docked } : { "aria-expanded": shown })}
        aria-label={label}
        className="context-pin"
        onClick={(event) => context.press(event.detail === 0)}
        title={docked ? "Unpin the chat’s context" : canDock ? "Keep the chat’s context here" : "The chat’s context"}
      >
        {docked ? <PanelCardPinned size={16} /> : <PanelCard size={16} />}
      </IconButton>
      {host !== null && (shown || drawn) && createPortal(
        chat ? <Facts {...props} context={context} /> : <Actions actions={actions} done={context.done} />,
        host,
      )}
    </>
  );
});
