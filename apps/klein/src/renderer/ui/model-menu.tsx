// The agent and its model, and how hard it thinks: a logo and two words on the composer's
// line, each with a short menu. The model's opens with the ones to pick from, whichever
// agent runs them; the agents' logos at its foot list all of theirs in the same place.

import { useMemo, useState, type ReactNode } from "react";
import type { ModelInfo, ProviderId, ReasoningEffort } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID } from "../../shared/ipc.js";
import { accountInUse } from "../../shared/provider-accounts.js";
import { modelVersion, shortModelName } from "../../shared/model-names.js";
import { useAgentModels } from "../agent-models.js";
import { heldUp, useStanding } from "../account-standing.js";
import { agentReady } from "../agent-setup.js";
import { agentBrand, BrandIcon } from "../brand-icons.js";
import type { ComposerAgents } from "../composer.js";
import { effortLabel, resetLabel, useChooseModel, usageLevel } from "../composer-extras.js";
import { ItemButton } from "../controls.js";
import { RefreshCw, Zap } from "../icons/index.js";
import { AGENT_ORDER } from "../mention-catalog.js";
import { effortLevels, fastModeEnabled, findModel, modelName } from "../model-list.js";
import { catalog, modelFacts, modelsOf, recentModels, searchModels, usualModels, type AgentCatalog, type ModelChoice } from "../model-picker.js";
import { agentLimit, modelLimit, usePlanWindows } from "../plan-limits.js";
import { openAccounts } from "../open-accounts.js";
import { isPinned, usePinnedModels } from "../pinned-models.js";
import { formatModelName, PROVIDER_LABELS } from "../state.js";
import { threadSource } from "../thread-mentions.js";
import { ChoiceMenu, useChoice, type Choice, type ChoiceTab } from "./choice-menu.js";

interface Props {
  /** One button for both: the reasoning is a tab of the model's menu. */
  compact?: boolean;
  provider: ProviderId | undefined;
  disabled: boolean;
  agents: ComposerAgents | undefined;
  model: string | null;
  models: readonly ModelInfo[] | null;
  discoveryError: string | undefined;
  modelChangeSupported: boolean;
  effort: ReasoningEffort | null;
  effortSupported: boolean;
  fastMode: boolean | undefined;
  onModelChange: (model: string) => void;
  onEffortChange: (effort: ReasoningEffort | null) => void;
  onFastModeChange: (enabled: boolean) => void;
  onRetryModels: (() => void) | undefined;
  /** Model ids Settings left out of this agent's menu. */
  hiddenIds?: readonly string[];
}

const MATCHES = 30;
const TONES = { low: undefined, mid: "warning", high: "error" } as const;
/** Tabs beside the agents', which go by their ids. */
const ACCOUNTS = "account", LEVELS = "level";

/** The name people use, then which one it is. */
const nameParts = (name: string): [string, string] => {
  const family = shortModelName(name);
  return family === undefined ? [name, ""] : [family, modelVersion(name).join(".")];
};

/** "Opus" and, quieter, "5.6". */
function Name({ name }: { name: string }) {
  const [family, version] = nameParts(name);
  return <>{family}{version !== "" && <> <span className="choice-quiet">{version}</span></>}</>;
}

/** Said in one line where it's the usual reason. */
const briefly = (reason: string) => (reason.startsWith("Wait for this chat to finish") ? "Other agents: once this chat is done" : reason);

const logo = (agent: ProviderId) => <BrandIcon brand={agentBrand(agent)} color size={14} />;

/** Said only when it matters: a plan that is running out. */
function runningOut(limit: ReturnType<typeof agentLimit>) {
  const tone = limit !== undefined ? TONES[usageLevel(limit.usedPercent / 100)] : undefined;
  if (limit === undefined || tone === undefined) return undefined;
  const resets = limit.resetsAt !== undefined ? resetLabel({ name: limit.id, resetsAt: limit.resetsAt }) : undefined;
  return { tone, label: limit.label, text: limit.usedPercent >= 100 ? resets ?? "Limit reached" : `${Math.round(limit.usedPercent)}% used` };
}

export function ModelMenu(p: Props) {
  const { provider, agents, model, models, effort } = p;
  const { wrapRef, open: choosing, show, close } = useChoice();
  const thinking = useChoice();
  const pins = usePinnedModels();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<string | null>(null);
  const toggleModels = () => {
    if (choosing) return close();
    setQuery("");
    setTab(null);
    show();
    agents?.onOpen?.();
  };
  useChooseModel(wrapRef, p.disabled, toggleModels);

  // ---- what there is to choose from ----
  const connectionId = agents?.connectionId;
  const known = useAgentModels(connectionId ?? LOCAL_CONNECTION_ID, choosing && connectionId !== undefined, agents?.projectId);
  const plans = usePlanWindows(choosing, connectionId === LOCAL_CONNECTION_ID);
  const own = useMemo(
    () => (provider !== undefined ? catalog(provider, models ?? known.agents[provider] ?? [], p.hiddenIds) : undefined),
    [provider, models, known, p.hiddenIds],
  );
  const catalogs = useMemo((): AgentCatalog[] => {
    if (!choosing) return [];
    const hidden = threadSource()?.hiddenModels?.() ?? {};
    const ready = (agents?.providers ?? []).filter(agentReady).map((status) => status.provider);
    // The chat's own agent too, even when it couldn't start another one. Always in
    // one order, so an agent is where it was in the last chat.
    return AGENT_ORDER
      .flatMap((agent) => (agent === provider ? (own !== undefined ? [own] : [])
        : ready.includes(agent) ? [catalog(agent, known.agents[agent] ?? [], hidden[agent])] : []))
      // One whose models are all hidden isn't wanted. One that names none runs on its default.
      .filter((entry) => modelsOf(entry).length > 0 || entry.offered.primary.length === 0);
  }, [choosing, agents?.providers, provider, own, known]);
  const recent = useMemo(
    () => (choosing && connectionId !== undefined ? recentModels([...(threadSource()?.chats?.() ?? [])], connectionId, catalogs, MATCHES) : []),
    [choosing, connectionId, catalogs],
  );

  const offered = own?.offered ?? { primary: [], more: [], fallback: undefined };
  const shown = findModel(offered, model) ?? (model === null ? offered.fallback : undefined);
  // Keep the trigger accurate even if the running model was hidden or retired.
  const selected: ModelInfo | undefined = shown ?? (model !== null ? { id: model, displayName: formatModelName(model) } : undefined);
  const levels = effortLevels(offered, shown);
  const level = effort !== null && levels.includes(effort) ? effort : null;
  const showEffort = p.effortSupported && levels.length > 0;
  const fast = provider === "codex" && fastModeEnabled(p.fastMode, shown);
  const canGoFast = provider === "codex" && shown?.supportsFastMode !== false;
  const providers = agents?.providers ?? null;
  const switchable = agents?.blockedReason === undefined;
  const label = selected !== undefined ? modelName(selected)
    : provider !== undefined ? PROVIDER_LABELS[provider]
      : providers === null ? "Finding agents…" : "Choose an agent";

  // ---- models ----
  const choose = ({ agent, model: next, effort: nextEffort }: ModelChoice) => {
    if (agent === provider) {
      if (next.id !== model && !(model === null && next === shown)) p.onModelChange(next.id);
      if (nextEffort !== undefined && nextEffort !== effort) p.onEffortChange(nextEffort);
      return;
    }
    // At the level it last ran at, unless one was asked for.
    const level = nextEffort ?? recent.find((choice) => choice.agent === agent && choice.model.id === next.id)?.effort;
    const offers = known.agents[agent];
    agents?.onPick(agent, {
      model: next.id,
      ...(level !== undefined ? { effort: level } : {}),
      ...(offers !== undefined && offers.length > 0 ? { models: [...offers] } : {}),
    });
  };
  const limitHint = (limit: ReturnType<typeof runningOut>) => (limit !== undefined ? { hint: <span data-tone={limit.tone} title={limit.label}>{limit.text}</span> } : {});
  const modelItem = (choice: ModelChoice): Choice => {
    const { agent, model: option } = choice;
    const name = modelName(option);
    const inUse = agent === provider && option.id === selected?.id;
    return {
      key: `${agent}:${option.id}`,
      text: name,
      name: <Name name={name} />,
      title: modelFacts(choice) || undefined,
      ...limitHint(runningOut(modelLimit(plans[agent], name))),
      selected: inUse,
      pin: { on: isPinned(pins.pinned, agent, option.id), toggle: () => pins.toggle(agent, option.id) },
      disabled: agent === provider ? !p.modelChangeSupported && !inUse : !switchable,
      run: () => choose(choice),
    };
  };
  /** Among other agents' models, each says whose it is, and what that agent's plan has left. */
  const mixed = (item: Choice, agent: ProviderId): Choice =>
    ({ ...limitHint(runningOut(agentLimit(plans[agent]))), ...item, lead: logo(agent), by: PROVIDER_LABELS[agent] });
  /** An agent that hasn't said what it runs. */
  const agentItem = (agent: ProviderId): Choice => ({
    key: agent, text: PROVIDER_LABELS[agent], name: PROVIDER_LABELS[agent], lead: logo(agent),
    title: agent !== provider && known.asking.includes(agent) ? "Loading its models" : "Runs on its default model",
    selected: agent === provider && selected === undefined,
    disabled: agent !== provider && !switchable,
    run: () => { if (agent !== provider) agents?.onPick(agent); },
  });

  /** All of one agent's, the older ones apart. */
  const allOf = (entry: AgentCatalog): Choice[] => {
    const { agent, list } = entry;
    // A custom ID stays there to pick, but a hidden model isn't offered again.
    const unlisted = agent === provider && selected !== undefined && shown === undefined && p.hiddenIds?.includes(selected.id) !== true ? [selected] : [];
    const items = [...unlisted, ...modelsOf(entry)].map((option) => modelItem({ agent, model: option }));
    const older = items.at(-list.more.length);
    if (list.more.length > 0 && items.length > list.more.length) older!.apart = true;
    if (items.length === 0) items.push(agentItem(agent));
    if (agent === provider && modelsOf(entry).length === 0 && models !== null && p.discoveryError !== undefined && p.onRetryModels !== undefined) {
      items.push({ key: "retry", text: "Load models again", name: "Load models again", title: p.discoveryError, stay: true, run: p.onRetryModels });
    }
    return items;
  };

  /** What it opens with. */
  const usual = (): Choice[] => {
    // With one agent there is nothing to choose between first.
    if (catalogs.length === 1) return allOf(catalogs[0]!);
    const current = provider !== undefined && selected !== undefined ? { agent: provider, id: selected.id } : undefined;
    const { pins: pinned, others } = usualModels(catalogs, pins.pinned, recent, current);
    const items = pinned.map((choice): Choice => {
      const item = mixed(modelItem(choice), choice.agent);
      return { ...item, pin: { ...item.pin!, unmarked: true } };
    });
    for (const entry of catalogs) {
      const { agent } = entry;
      if (modelsOf(entry).length === 0) items.push(...allOf(entry).map((item) => (item.key === "retry" ? item : mixed(item, agent))));
      else items.push(...others.filter((choice) => choice.agent === agent).map((choice) => mixed(modelItem(choice), agent)));
    }
    if (agents?.onRecheck !== undefined && providers !== null && !providers.some(agentReady)) {
      const { onRecheck } = agents;
      items.push({
        key: "recheck", lead: <RefreshCw aria-hidden="true" size={14} />, text: "Check again", name: "Check again",
        apart: items.length > 0, stay: true, run: () => void onRecheck(),
      });
    }
    return items;
  };

  const found = (needle: string): Choice[] => {
    const items = searchModels(catalogs, needle, recent).slice(0, MATCHES).map((choice): Choice => mixed({
      ...modelItem(choice),
      // At another level it isn't what runs now.
      ...(choice.effort != null && choice.effort !== (level ?? fallback) ? { selected: false } : {}),
      name: (
        <>
          <Name name={modelName(choice.model)} />
          {choice.effort != null && <> <span className="choice-quiet">{effortLabel(choice.effort)}</span></>}
        </>
      ),
    }, choice.agent));
    if (severalAccounts) {
      items.push(...accountItems().filter(({ text }) => text.toLowerCase().includes(needle.toLowerCase())).map((item) => ({ ...item, hint: item.hint ?? "Account" })));
    }
    if (provider !== undefined && p.modelChangeSupported && !/\s/.test(needle)
      && ![...offered.primary, ...offered.more].some((option) => option.id.toLowerCase() === needle.toLowerCase())) {
      items.push({
        key: "custom", text: needle, name: `Use “${needle}”`, title: `As a model ID for ${PROVIDER_LABELS[provider]}`,
        run: () => choose({ agent: provider, model: { id: needle, displayName: needle } }),
      });
    }
    return items;
  };

  // ---- accounts ----
  const { onAccount } = agents ?? {};
  const elsewhere = connectionId !== undefined && connectionId !== LOCAL_CONNECTION_ID;
  const standing = useStanding(onAccount !== undefined && !(elsewhere && agents?.offline === true) ? provider : undefined, { connectionId, again: elsewhere && choosing });
  const accounts = standing?.accounts.filter((account) => account.enabled) ?? [];
  const severalAccounts = onAccount !== undefined && accounts.length > 1;
  const now = Date.now();
  const account = severalAccounts ? accounts.find(({ id }) => id === agents?.account) ?? accountInUse(accounts, now, standing!.switching) : undefined;
  const accountItems = (): Choice[] => accounts.map((entry) => {
    const held = heldUp(entry, now);
    return {
      key: `account:${entry.id}`,
      text: entry.label !== undefined && entry.email !== undefined ? `${entry.name}, ${entry.email}` : entry.name,
      name: <span className="choice-long">{entry.name}</span>,
      title: entry.email ?? entry.name,
      ...(held !== undefined ? { hint: held } : {}),
      selected: entry === account,
      disabled: entry.signedIn === false,
      run: () => { if (entry !== account) onAccount!(entry.id); },
    };
  });

  // ---- levels ----
  // Not "Auto": that is what the agent may do, right beside it.
  const fallback = shown?.defaultReasoningEffort;
  const levelLabel = level !== null ? effortLabel(level) : fallback !== undefined ? effortLabel(fallback) : "Default";
  const levelItems = (): Choice[] => [
    ...(showEffort
      ? [
        {
          key: "default", text: "Default", name: "Default", selected: level === null,
          ...(fallback !== undefined ? { hint: effortLabel(fallback) } : {}), run: () => p.onEffortChange(null),
        },
        ...levels.map((entry: ReasoningEffort): Choice => ({
          key: entry, text: effortLabel(entry), name: effortLabel(entry), selected: level === entry, run: () => p.onEffortChange(entry),
        })),
      ]
      : []),
    ...(canGoFast
      ? [{ key: "fast", text: "Fast", name: "Fast", title: "May use more credits", apart: showEffort, stay: true, selected: fast, run: () => p.onFastModeChange(!fast) }]
      : []),
  ];
  const hasLevels = showEffort || canGoFast;
  const joined = p.compact === true && hasLevels;
  const levelText = showEffort ? `Reasoning: ${levelLabel}${fast ? ", Fast mode" : ""}` : `Speed: ${fast ? "Fast" : "Standard"}`;
  const fastMark = fast && <Zap aria-hidden="true" className="model-trigger-fast" size={12} />;

  // ---- the menu's foot ----
  const inTab = catalogs.find(({ agent }) => agent === tab);
  const tabs = (): ChoiceTab[] => {
    const all: ChoiceTab[] = catalogs.length < 2 ? [] : catalogs.map(({ agent }) => {
      const limit = runningOut(agentLimit(plans[agent]));
      return {
        key: agent, name: logo(agent), text: PROVIDER_LABELS[agent], quiet: agent !== provider && !switchable, tone: limit?.tone,
        ...(limit !== undefined ? { title: `${PROVIDER_LABELS[agent]}\n${limit.label}: ${limit.text}` } : {}),
      };
    });
    // These are the chat's, not of another agent being looked at.
    const away = query.trim() === "" && inTab !== undefined && inTab.agent !== provider;
    if (severalAccounts) {
      const held = account && heldUp(account, now);
      const name = account?.name ?? "No account";
      all.push({ key: ACCOUNTS, name: <span>{name}</span>, text: `Account: ${name}`, end: true, away, ...(held !== undefined ? { tone: "warning", title: `Account: ${name}\n${held}` } : {}) });
    }
    if (joined) {
      all.push({ key: LEVELS, name: <><span>{showEffort ? levelLabel : "Speed"}</span>{fastMark}</>, text: levelText, end: true, away });
    }
    return all;
  };
  const listed = (): { items: Choice[]; heading: string } => {
    if (tab === ACCOUNTS && severalAccounts) {
      return {
        heading: `${PROVIDER_LABELS[provider!]} account`,
        // Signing in to one more happens at the computer it is for.
        items: [...accountItems(), ...(elsewhere ? [] : [{ key: "add-account", text: "Add account", name: "Add account", apart: true, run: () => openAccounts(provider) }])],
      };
    }
    if (tab === LEVELS && joined) return { heading: showEffort ? "Reasoning" : "Speed", items: levelItems() };
    return inTab !== undefined ? { heading: PROVIDER_LABELS[inTab.agent], items: allOf(inTab) } : { heading: "Search models", items: usual() };
  };
  const menu = (): ReactNode => {
    const { items, heading } = listed();
    const foot = tabs();
    const needle = query.trim();
    return (
      <ChoiceMenu
        wrapRef={wrapRef}
        label="Model"
        close={close}
        items={needle !== "" ? found(needle) : items}
        note={!p.modelChangeSupported && provider !== undefined ? "The model can’t change in a running chat"
          : !switchable ? briefly(agents!.blockedReason!) : undefined}
        search={{ placeholder: heading, empty: known.loading ? "Loading models…" : "No model matches", onQuery: setQuery }}
        tabs={foot.length > 0 ? { label: "Show", tabs: foot, at: tab, onChange: setTab } : undefined}
      />
    );
  };

  return (
    <>
      <div className="mode-wrap" ref={wrapRef}>
        <ItemButton
          kind="trigger"
          aria-expanded={choosing}
          aria-haspopup="listbox"
          aria-label={`Model: ${selected !== undefined ? nameParts(label).join(" ").trim() : label}${joined ? `, ${levelText}` : ""}`}
          className="mode-trigger model-trigger"
          disabled={p.disabled}
          onClick={toggleModels}
          title={[provider && PROVIDER_LABELS[provider], account && `Account: ${account.name}`, shown?.description ?? model].filter(Boolean).join("\n")}
        >
          {provider !== undefined && logo(provider)}
          <span className="model-trigger-label">{selected !== undefined ? <Name name={label} /> : label}</span>
          {joined && showEffort && <span className="model-trigger-level">{levelLabel}</span>}
          {joined && fastMark}
        </ItemButton>
        {choosing && menu()}
      </div>
      {hasLevels && !joined && (
        <div className="mode-wrap" ref={thinking.wrapRef}>
          <ItemButton
            kind="trigger"
            aria-expanded={thinking.open}
            aria-haspopup="listbox"
            aria-label={levelText}
            className="mode-trigger level-trigger"
            disabled={p.disabled}
            onClick={() => (thinking.open ? thinking.close() : thinking.show())}
          >
            {showEffort ? levelLabel : "Speed"}
            {fastMark}
          </ItemButton>
          {thinking.open && <ChoiceMenu wrapRef={thinking.wrapRef} label="Reasoning" close={thinking.close} items={levelItems()} />}
        </div>
      )}
    </>
  );
}
