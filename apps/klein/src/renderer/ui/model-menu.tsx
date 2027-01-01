// The agent and its model, and how hard it thinks: a logo and two words on the composer's
// line, each with a short menu. The pinned models are in it, and every agent's
// open beside its name, so picking a model picks its agent.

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
import { catalog, modelFacts, modelsOf, recentModels, searchModels, type AgentCatalog, type ModelChoice } from "../model-picker.js";
import { agentLimit, modelLimit, usePlanWindows } from "../plan-limits.js";
import { openAccounts } from "../open-accounts.js";
import { isPinned, usePinnedModels } from "../pinned-models.js";
import { formatModelName, PROVIDER_LABELS } from "../state.js";
import { threadSource } from "../thread-mentions.js";
import { ChoiceMenu, useChoice, type Choice } from "./choice-menu.js";

interface Props {
  /** One button for both: the reasoning opens from a row of the model's menu. */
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

const RECENT = 12;
const MATCHES = 30;
const TONES = { low: undefined, mid: "warning", high: "error" } as const;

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

export function ModelMenu(p: Props) {
  const { provider, agents, model, models, effort } = p;
  const { wrapRef, open: choosing, show, close } = useChoice();
  const thinking = useChoice();
  const pins = usePinnedModels();
  const [query, setQuery] = useState("");
  const showModels = () => {
    setQuery("");
    show();
    agents?.onOpen?.();
  };
  const toggleModels = () => (choosing ? close() : showModels());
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
    // Include the current agent even when it cannot start another chat.
    // Always in one order, so an agent is where it was in the last chat.
    return AGENT_ORDER.flatMap((agent) => (agent === provider ? (own !== undefined ? [own] : [])
      : ready.includes(agent) ? [catalog(agent, known.agents[agent] ?? [], hidden[agent])] : []));
  }, [choosing, agents?.providers, provider, own, known]);
  const recent = useMemo(
    () => (choosing && connectionId !== undefined ? recentModels([...(threadSource()?.chats?.() ?? [])], connectionId, catalogs, RECENT) : []),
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
  const label = selected !== undefined ? modelName(selected)
    : provider !== undefined ? PROVIDER_LABELS[provider]
      : providers === null ? "Finding agents…" : "Choose an agent";

  // ---- accounts ----
  const { onAccount } = agents ?? {};
  const standing = useStanding(onAccount !== undefined ? provider : undefined);
  const accounts = standing?.accounts.filter((account) => account.enabled) ?? [];
  const severalAccounts = onAccount !== undefined && accounts.length > 1;
  const now = Date.now();
  const account = severalAccounts ? accounts.find(({ id }) => id === agents?.account) ?? accountInUse(accounts, now, standing!.switching) : undefined;
  const accountItems = (): Choice[] => accounts.map((entry) => {
    const held = heldUp(entry, now);
    return {
      key: `account:${entry.id}`,
      text: entry.label !== undefined && entry.email !== undefined ? `${entry.name}, ${entry.email}` : entry.name,
      name: entry.name,
      title: entry.label !== undefined ? entry.email : undefined,
      ...(held !== undefined ? { hint: held } : {}),
      selected: entry === account,
      disabled: entry.signedIn === false,
      run: () => { if (entry !== account) onAccount!(entry.id); },
    };
  });

  // ---- models ----
  const shownId = selected?.id;

  const choose = ({ agent, model: next, effort: nextEffort }: ModelChoice) => {
    if (agent === provider) {
      if (next.id !== model && !(model === null && next === shown)) p.onModelChange(next.id);
      if (nextEffort !== undefined && nextEffort !== effort) p.onEffortChange(nextEffort);
      return;
    }
    const offers = known.agents[agent];
    agents?.onPick(agent, {
      model: next.id,
      ...(nextEffort !== undefined ? { effort: nextEffort } : {}),
      ...(offers !== undefined && offers.length > 0 ? { models: [...offers] } : {}),
    });
  };

  const switchable = agents?.blockedReason === undefined;
  /** Said only when it matters: a plan that is running out. */
  const runningOut = (limit: ReturnType<typeof agentLimit>): ReactNode => {
    const tone = limit !== undefined ? TONES[usageLevel(limit.usedPercent / 100)] : undefined;
    if (limit === undefined || tone === undefined) return undefined;
    const resets = limit.resetsAt !== undefined ? resetLabel({ name: limit.id, resetsAt: limit.resetsAt }) : undefined;
    return (
      <span data-tone={tone} title={limit.label}>
        {limit.usedPercent >= 100 ? resets ?? "Limit reached" : `${Math.round(limit.usedPercent)}% used`}
      </span>
    );
  };

  const modelItem = (choice: ModelChoice): Choice => {
    const { agent, model: option } = choice;
    const name = modelName(option);
    const selected = agent === provider && option.id === shownId;
    const hint = runningOut(modelLimit(plans[agent], name));
    return {
      key: `${agent}:${option.id}`,
      text: name,
      name: <Name name={name} />,
      title: modelFacts(choice) || undefined,
      ...(hint !== undefined ? { hint } : {}),
      selected,
      pin: { on: isPinned(pins.pinned, agent, option.id), toggle: () => pins.toggle(agent, option.id) },
      disabled: agent === provider ? !p.modelChangeSupported && !selected : !switchable,
      run: () => choose(choice),
    };
  };
  /** Its models, each at the level it last ran at. */
  const itemsOf = (entry: AgentCatalog, models: readonly ModelInfo[]): Choice[] =>
    models.map((option) => modelItem(
      (entry.agent !== provider ? recent.find((choice) => choice.agent === entry.agent && choice.model.id === option.id) : undefined)
        ?? { agent: entry.agent, model: option },
    ));

  const found = (needle: string): Choice[] => {
    const items = searchModels(catalogs, needle, recent).slice(0, MATCHES).map((choice): Choice => ({
      ...modelItem(choice),
      name: (
        <>
          <Name name={modelName(choice.model)} />
          {choice.effort != null && <> <span className="choice-quiet">{effortLabel(choice.effort)}</span></>}
        </>
      ),
      hint: PROVIDER_LABELS[choice.agent],
    }));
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

  /** Keep custom IDs selectable, but never add a hidden model back to the menu. */
  const offers = (entry: AgentCatalog): Choice[] => {
    const mine = entry.agent === provider;
    const older = itemsOf(entry, entry.list.more);
    if (older[0] !== undefined && entry.list.primary.length > 0) older[0].apart = true;
    const unlisted = mine && selected !== undefined && shown === undefined && !p.hiddenIds?.includes(selected.id) ? [selected] : [];
    const items = [...itemsOf(entry, [...unlisted, ...entry.list.primary]), ...older];
    if (mine && modelsOf(entry).length === 0 && models !== null && p.discoveryError !== undefined && p.onRetryModels !== undefined) {
      items.push({ key: "retry", text: "Load models again", name: "Load models again", title: p.discoveryError, stay: true, run: p.onRetryModels });
    }
    return items;
  };

  const listed = (): Choice[] => {
    const items = pins.pinned.flatMap(({ provider: agent, model: id }): Choice[] => {
      const entry = catalogs.find((other) => other.agent === agent);
      const option = entry && modelsOf(entry).find((other) => other.id === id);
      return option === undefined ? [] : itemsOf(entry!, [option]).map((item) => ({ ...item, key: `pinned:${item.key}`, lead: logo(agent), pin: { ...item.pin!, unmarked: true } }));
    });
    const inSight = items.some((item) => item.selected === true);
    const apart = (group: Choice[]) => {
      if (group[0] !== undefined) items.push({ ...group[0], apart: items.length > 0 }, ...group.slice(1));
    };
    const rows = catalogs.filter(({ list, offered }) =>
      list.primary.length || list.more.length || (!offered.primary.length && !offered.more.length)
    ).map((entry): Choice => {
      const { agent } = entry;
      const list = offers(entry);
      const hint = runningOut(agentLimit(plans[agent]));
      return {
        key: agent,
        lead: logo(agent),
        text: PROVIDER_LABELS[agent],
        name: PROVIDER_LABELS[agent],
        ...(hint !== undefined ? { hint } : {}),
        // Where the menu starts when the model in use isn't pinned.
        selected: agent === provider && !inSight,
        disabled: agent !== provider && !switchable,
        // One that names no models runs on its default.
        ...(list.length > 0 ? { items: list } : { run: () => { if (agent !== provider) agents?.onPick(agent); } }),
      };
    });
    // With one agent and nothing pinned, its name would be a door to the only room.
    if (items.length === 0 && rows.length === 1 && rows[0]!.items !== undefined) items.push(...rows[0]!.items);
    else apart(rows);
    const rest: Choice[] = [];
    if (agents?.onRecheck !== undefined && providers !== null && !providers.some(agentReady)) {
      const { onRecheck } = agents;
      rest.push({ key: "recheck", lead: <RefreshCw aria-hidden="true" size={14} />, text: "Check again", name: "Check again", stay: true, run: () => void onRecheck() });
    }
    apart(rest);
    const settings: Choice[] = severalAccounts ? [{
      key: "account", text: `Account: ${account?.name ?? "none"}`, name: "Account", hint: account?.name,
      items: [...accountItems(), { key: "add-account", text: "Add account", name: "Add account", apart: true, run: () => openAccounts(provider) }],
    }] : [];
    if (joined) {
      settings.push({
        key: "level", text: showEffort ? `Reasoning: ${levelLabel}` : "Speed", name: showEffort ? "Reasoning" : "Speed",
        hint: showEffort ? `${levelLabel}${fast ? ", Fast" : ""}` : fast ? "Fast" : "Standard", items: levelItems(),
      });
    }
    apart(settings);
    return items;
  };
  const note = !p.modelChangeSupported && provider !== undefined ? "The model can’t change in a running chat"
    : !switchable ? briefly(agents!.blockedReason!) : undefined;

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
        {choosing && (
          <ChoiceMenu
            wrapRef={wrapRef}
            label="Model"
            close={close}
            items={query.trim() !== "" ? found(query.trim()) : listed()}
            note={note}
            search={{ placeholder: "Search models", empty: known.loading ? "Loading models…" : "No model matches", onQuery: setQuery }}
          />
        )}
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
