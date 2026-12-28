import { memo, useState } from "react";
import { AlertCircle, Archive, ArchiveRestore, ChevronRight, GitBranch, Loader2, Trash2 } from "./icons/index.js";
import type { PermissionMode, ProviderId, ProviderStatus, ReasoningEffort } from "@klein-kit/core";
import { IconButton, ItemButton } from "./controls.js";
import { allowedMode, allowsMore } from "../shared/ipc.js";
import { canDelegate } from "../shared/model-names.js";
import { LOCAL_CONNECTION_ID, NO_PROJECT } from "../shared/ipc.js";
import type { ChatSummary, ConnectionInfo, Project, PromptInput, ProviderModels, ServerFolder } from "../shared/ipc.js";
import { BrandIcon, PROVIDER_BRANDS } from "./brand-icons.js";
import { AgentHelp } from "./agent-setup.js";
import { Composer } from "./composer.js";
import type { ComposerContextDraft, ComposerContextItem } from "./composer-context.js";
import type { BuiltinCommand } from "./composer-extras.js";
import { useMinuteClock } from "./hooks.js";
import { groupOf } from "./project-groups.js";
import { formatAge, PROVIDER_LABELS, type AgentChoice, type Prefill } from "./state.js";
import { isBrief } from "./problems.js";
import { agentStartProblem, Recovery, type RecoveryAgent } from "./recovery.js";
import { StartLayout } from "./ui/start.js";

const NO_CONTEXT: never[] = [];
const noop = () => undefined;

/**
 * A new chat is just a composer: the tray picks the project and machine,
 * the model menu picks the agent, and sending starts the session.
 */
export const StartPage = memo(
  function StartPage({
  pet,
  vimMode,
  censorSwearWords = false,
  active,
  projectId,
  connectionId,
  projects,
  connections,
  chats,
  providers,
  provider,
  cached,
  loadingModels,
  modelDiscoveryError,
  onRetryModels,
  hiddenModels = [],
  onRecheckProviders,
  onSetUpAccount,
  signInDismissed,
  onDismissSignIn,
  model,
  effort,
  fastMode,
  mode,
  homeDir,
  starting,
  error,
  prefill,
  initialDraft,
  onDraftChange,
  worktree,
  worktreeBlocked,
  uncommitted,
  draftId,
  contextItems,
  onAddContext,
  onRemoveContext,
  recentProjectIds,
  onPickProject,
  onAddProject,
  serverFolders,
  onAddServerFolder,
  onPickConnection,
  onManageServers,
  machineIsolate,
  onMachineIsolate,
  onPickProvider,
  onModelChange,
  onEffortChange,
  onFastModeChange,
  onModeChange,
  onCheckAgents,
  builtins,
  onBuiltin,
  onSend,
  onSentAway,
  onResume,
  onUnarchive,
  onDeleteChat,
  onPrefillApplied,
  onTypedChange,
}: {
  /** The new chat's pet, on the composer. */
  pet?: React.ReactNode;
  vimMode: boolean;
  censorSwearWords?: boolean;
  active: boolean;
  projectId: string;
  connectionId: string;
  projects: Project[];
  connections: ConnectionInfo[];
  chats: ChatSummary[];
  providers: ProviderStatus[] | null;
  /** The agent the first message will start; undefined until one is found. */
  provider: ProviderId | undefined;
  /** The agent's models, asked of it live; undefined until the probe answers. */
  cached: ProviderModels | undefined;
  loadingModels: boolean;
  /** Why asking the agent for its models failed. */
  modelDiscoveryError: string | undefined;
  onRetryModels: () => void;
  /** Model ids Settings left out of this agent's menu. */
  hiddenModels?: readonly string[];
  /** Look for agents again, after installing or signing into one. */
  onRecheckProviders: () => Promise<void>;
  /** Opens the welcome at its accounts; left out for another computer's. */
  onSetUpAccount?: (() => void) | undefined;
  /** Agents whose sign-in note was dismissed on this connection. */
  signInDismissed: ReadonlySet<ProviderId> | undefined;
  onDismissSignIn: (provider: ProviderId) => void;
  model: string | null;
  effort: ReasoningEffort | null;
  fastMode: boolean | undefined;
  mode: PermissionMode;
  homeDir: string;
  /** The first message is starting the session; the page holds it until the chat can show it. */
  starting: boolean;
  error: string | undefined;
  prefill: Prefill | undefined;
  /** What was typed here before, should the page mount again. */
  initialDraft: string;
  onDraftChange: (text: string) => void;
  worktree: boolean;
  /** Why this folder can't have a worktree; undefined when it can, or isn't known yet. */
  worktreeBlocked: string | undefined;
  /** Changes not yet committed here, which a worktree (cut from the last commit) won't have. */
  uncommitted: number;
  recentProjectIds: () => readonly string[];
  onPickProject: (projectId: string) => void;
  onAddProject: () => void;
  /** Folders the selected server offers that aren't projects here yet are listed too. */
  serverFolders: readonly ServerFolder[];
  onAddServerFolder: (path: string) => void;
  onPickConnection: (connectionId: string) => void;
  onManageServers: () => void;
  machineIsolate?: boolean;
  onMachineIsolate?: (isolate: boolean) => void;
  onPickProvider: (provider: ProviderId, choice?: AgentChoice) => void;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: ReasoningEffort | null) => void;
  onFastModeChange: (enabled: boolean) => void;
  onModeChange: (mode: PermissionMode) => void;
  /** The agent menu opened: look again for installed agents. */
  onCheckAgents: () => void;
  /** Klein's own slash commands that make sense before the chat starts. */
  builtins: readonly BuiltinCommand[];
  /** True once it ran, or why it couldn't. */
  onBuiltin: (name: string, args: string) => true | string;
  /** Where files attached before the chat exists wait for its first prompt. */
  draftId: string;
  /** What's attached so far; kept by the tab, so it survives switching away. */
  contextItems: readonly ComposerContextItem[];
  onAddContext: (draft: ComposerContextDraft) => void;
  onRemoveContext: (id: string) => void;
  onSend: (input: PromptInput) => Promise<void | false>;
  onSentAway: () => void;
  onResume: (chat: ChatSummary) => void;
  /** An archived chat back into the lists. */
  onUnarchive?: (chat: ChatSummary) => void;
  /** Delete an archived chat for good (asks first). */
  onDeleteChat?: (chat: ChatSummary) => void;
  onPrefillApplied: () => void;
  onTypedChange: (typed: boolean) => void;
}) {
  const connection = connections.find((entry) => entry.id === connectionId);
  const local = connection?.kind !== "remote";
  const machine = local ? undefined : connection?.label;
  const offline = !local && connection?.status !== "connected";
  const agent: RecoveryAgent | undefined = provider !== undefined
    ? {
        provider, status: providers?.find((entry) => entry.provider === provider), machine, offline, model,
        canChooseModel: !starting, onRecheck: onRecheckProviders,
      }
    : undefined;
  const problem = error !== undefined && agent !== undefined ? agentStartProblem(error, agent) : undefined;
  // Said once: a start that failed for the sign-in has the same steps as the note before it.
  const noted = problem === "sign-in" && provider !== undefined ? new Set(signInDismissed).add(provider) : signInDismissed;
  // Only a folder on the machine the chat runs on counts as picked.
  const project = projects.find(
    (entry) => entry.id === projectId && entry.connectionId === (local ? undefined : connectionId),
  );
  const projectless = connectionId === LOCAL_CONNECTION_ID && projectId === NO_PROJECT;
  const now = useMinuteClock();
  // Include archived chats from clones of this project on other machines.
  const group = projectId === "" ? undefined : groupOf(projectId);
  const archived = chats.filter((chat) => chat.archived === true && (
    chat.projectId === projectId ? chat.connectionId === connectionId : group !== undefined && groupOf(chat.projectId) === group
  ));
  const [archiveOpen, setArchiveOpen] = useState(false);

  // A server that limits modes runs a stricter one, never one with more access than was picked.
  const runsIn = allowedMode(connection?.permissionModes, mode);
  const raised = allowsMore(runsIn, mode);

  const startingLabel = `Starting ${provider !== undefined ? PROVIDER_LABELS[provider] : "the agent"}…`;

  return (
    <StartLayout
      active={active}
      starting={starting}
      // Announce startup outside the inert controls. React 18 passes inert as a string.
      announce={<span className="visually-hidden" role="status">{active && starting && startingLabel}</span>}
      composer={
        <Composer
          pet={pet}
          vimMode={vimMode}
          censorSwearWords={censorSwearWords}
          agents={{
            providers,
            onPick: onPickProvider,
            connectionId,
            projectId,
            onOpen: onCheckAgents,
            onRecheck: onRecheckProviders,
            signInDismissed: noted,
            onDismissSignIn,
            machine,
            offline,
          }}
          attachmentsSupported={provider !== undefined}
          {...(connection?.maxUploadBytes !== undefined ? { maxAttachmentBytes: connection.maxUploadBytes } : {})}
          builtins={builtins}
          chatId={draftId}
          contextItems={contextItems}
          disabled={starting || (!projectless && project === undefined) || provider === undefined}
          initialDraft={initialDraft}
          effort={effort}
          effortSupported={cached?.effortSupported ?? false}
          fastMode={fastMode}
          fileTarget={local && project !== undefined ? { projectId } : null}
          focusRequest={0}
          focused={active}
          mode={raised ? mode : runsIn}
          modes={connection?.permissionModes}
          chooseMode={raised}
          remote={!local}
          hiddenModels={hiddenModels}
          model={model}
          modelChangeSupported={provider !== undefined}
          modelDiscoveryError={modelDiscoveryError}
          onRetryModels={onRetryModels}
          delegates={local && canDelegate(provider)}
          projectId={projectId}
          models={cached?.models ?? (loadingModels ? null : NO_CONTEXT)}
          prefill={prefill}
          provider={provider}
          queue={NO_CONTEXT}
          running={false}
          sessionId=""
          setup={{
            projects,
            projectId,
            connections,
            connectionId,
            homeDir,
            recentProjectIds,
            onPickProject,
            onAddProject,
            serverFolders,
            onAddServerFolder,
            onPickConnection,
            onManageServers,
            machineIsolate, onMachineIsolate,
          }}
          variant="hero"
          onAddContext={onAddContext}
          onBuiltin={onBuiltin}
          onCancelQueued={noop}
          onEffortChange={onEffortChange}
          onFastModeChange={onFastModeChange}
          onHeightChange={noop}
          onInterrupt={noop}
          onModeChange={onModeChange}
          onModelChange={onModelChange}
          onDraftChange={onDraftChange}
          onRemoveContext={onRemoveContext}
          onSend={onSend}
          onSentAway={onSentAway}
          onPrefillApplied={onPrefillApplied}
          onTypedChange={onTypedChange}
        />
      }
      // Nothing to start a chat with: say how to get an agent going, not just that one is missing.
      agentHelp={providers !== null && provider === undefined && (
          <div className="start-agents">
            <AgentHelp providers={providers} onRecheck={onRecheckProviders} onSetUp={onSetUpAccount} />
          </div>
        )}
      status={starting ? (
          <div className="start-error" data-busy>
            <Loader2 className="spin" size={14} /> {startingLabel}
          </div>
        ) : error !== undefined ? (
          <div className="start-error" role="alert">
            <AlertCircle size={14} />
            {agent !== undefined && (problem !== undefined || !isBrief(error))
              ? <Recovery agent={agent} key={error} message={error} problem={problem} title={problem === undefined ? `${PROVIDER_LABELS[agent.provider]} couldn't start.` : undefined} />
              : <span className="start-error-text">{error}</span>}
          </div>
        ) : worktree && worktreeBlocked !== undefined && local ? (
          <div className="start-error" data-scrim="soft" data-tone="note">
            <GitBranch size={14} />
            {worktreeBlocked}. This chat runs in the folder itself.
          </div>
        ) : worktree && local && uncommitted > 0 && (
          <div className="start-error" data-scrim="soft" data-tone="note">
            <GitBranch size={14} />
            {uncommitted === 1 ? "1 uncommitted change stays" : `${uncommitted} uncommitted changes stay`} behind: the
            worktree starts from the last commit.
          </div>
        )}
      archived={archived.length > 0 && (
          <div className="start-archive" data-scrim>
            <ItemButton
              kind="row"
              aria-expanded={archiveOpen}
              className="recent-row archive-toggle"
              onClick={() => setArchiveOpen((open) => !open)}
            >
              <Archive size={16} />
              <span className="recent-title">Archived</span>
              <span className="recent-meta">{archived.length}</span>
              <ChevronRight className="archive-chevron" size={14} />
            </ItemButton>
            {archiveOpen && archived.map((chat) => (
              <div className="recent-row archived-row" key={chat.id} role="group" aria-label={chat.title}>
                <ItemButton kind="row" className="archived-open" onClick={() => onResume(chat)} title={`Open “${chat.title}”`}>
                  <BrandIcon brand={PROVIDER_BRANDS[chat.provider]} size={16} title={PROVIDER_LABELS[chat.provider]} />
                  <span className="recent-title">{chat.title}</span>
                  <span className="recent-meta" title={new Date(chat.updatedAt).toLocaleString()}>
                    {formatAge(now - chat.updatedAt, true)}
                  </span>
                </ItemButton>
                {onUnarchive !== undefined && (
                  <IconButton size="sm" aria-label={`Unarchive “${chat.title}”`} className="archived-action" onClick={() => onUnarchive(chat)} title="Unarchive">
                    <ArchiveRestore size={14} />
                  </IconButton>
                )}
                {onDeleteChat !== undefined && (
                  <IconButton danger size="sm" aria-label={`Delete chat “${chat.title}”`} className="archived-action" onClick={() => onDeleteChat(chat)} title="Delete…">
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
        )}
    />
  );
  },
  (prev, next) => {
    if (!prev.active && !next.active) return true;
    const keys = Object.keys(next) as (keyof typeof next)[];
    if (keys.length !== Object.keys(prev).length) return false;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      if (!Object.is(prev[key], next[key])) return false;
    }
    return true;
  },
);
