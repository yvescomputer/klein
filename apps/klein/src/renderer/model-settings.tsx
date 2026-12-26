import { useCallback, useEffect, useMemo, useState } from "react";
import type { ProviderId, ProviderStatus, ReasoningEffort } from "@klein-kit/core";
import { LOCAL_CONNECTION_ID, PROVIDER_LABELS, type ProviderModels, type Settings } from "../shared/ipc.js";
import { agentReady } from "./agent-setup.js";
import { agentBrand, BrandIcon } from "./brand-icons.js";
import { effortLabel } from "./composer-extras.js";
import { Button, Disclosure, ItemButton, Row, Toggle } from "./controls.js";
import { ChevronDown, Loader2 } from "./icons/index.js";
import { effortLevels, findModel, mixesProviders, modelName } from "./model-list.js";
import { catalog, modelFacts, modelsOf, searchModels, type AgentCatalog, type ModelChoice } from "./model-picker.js";
import { Select } from "./select.js";
import { formatModelName } from "./state.js";
import { ChoiceMenu, useChoice, type Choice } from "./ui/choice-menu.js";

export const PROVIDER_ORDER = Object.keys(PROVIDER_LABELS) as ProviderId[];
type CatalogEntry = "loading" | { error: string } | ProviderModels;
export type CatalogModels = Partial<Record<ProviderId, CatalogEntry>>;

/** Probes start agents. Wait until Models opens and reuse the answers across settings pages. */
export function useModelCatalog(active: boolean, projectId: string) {
  const [agents, setAgents] = useState<ProviderStatus[] | "failed" | null>(null);
  const [models, setModels] = useState<CatalogModels>({});

  const load = useCallback(async (provider: ProviderId) => {
    setModels((current) => ({ ...current, [provider]: "loading" }));
    let entry: CatalogEntry;
    try {
      entry = await window.klein.probeModels(LOCAL_CONNECTION_ID, provider, projectId);
    } catch (error) {
      entry = { error: error instanceof Error ? error.message : "Couldn’t load models." };
    }
    setModels((current) => ({ ...current, [provider]: entry }));
  }, [projectId]);

  useEffect(() => {
    if (!active || agents !== null) return;
    let live = true;
    void window.klein.detectProviders(LOCAL_CONNECTION_ID).then((found) => {
      if (!live) return;
      setAgents(found);
      for (const status of found) if (agentReady(status)) void load(status.provider);
    }, () => { if (live) setAgents("failed"); });
    return () => { live = false; };
  }, [active, agents, load]);

  return {
    agents, models, load,
    refresh: () => setAgents(null),
  };
}

type ModelSettings = Pick<Settings, "defaultModel" | "defaultEffort" | "hiddenModels">;
type Change = (patch: Partial<ModelSettings>) => void;

function ProviderIcon({ provider }: { provider: ProviderId }) {
  return <BrandIcon brand={agentBrand(provider)} color size={16} />;
}

/** The composer's searchable menu, with the provider alongside every model. */
function DefaultPicker({ catalogs, settings, selected, onPick, loading }: {
  catalogs: AgentCatalog[];
  settings: ModelSettings;
  selected: ModelChoice | undefined;
  onPick: (choice: ModelChoice | null) => void;
  loading: boolean;
}) {
  const { defaultModel } = settings;
  const { wrapRef, open, close, show } = useChoice();
  const [query, setQuery] = useState("");
  const name = selected ? modelName(selected.model) : defaultModel ? formatModelName(defaultModel.model) : "Automatic";
  const options = (): Choice[] => {
    const needle = query.trim();
    const matches = needle
      ? searchModels(catalogs, needle)
      : catalogs.flatMap((entry) => modelsOf(entry).map((model): ModelChoice => ({ agent: entry.agent, model })));
    const items = matches.map((choice): Choice => {
      const { agent, model, effort } = choice;
      const label = modelName(model);
      return {
        key: `${agent}:${model.id}`,
        text: label,
        lead: <ProviderIcon provider={agent} />,
        name: effort ? `${label} · ${effortLabel(effort)}` : label,
        hint: model.provider ? `${PROVIDER_LABELS[agent]} · ${model.provider}` : PROVIDER_LABELS[agent],
        title: modelFacts(choice),
        selected: selected?.agent === agent && selected.model.id === model.id,
        run: () => onPick(choice),
      };
    });
    if (!needle) {
      items.unshift({
        key: "automatic", text: "Automatic", name: "Automatic", hint: "Last used provider",
        selected: !defaultModel, run: () => onPick(null),
      });
      if (items[1]) items[1].apart = true;
    }
    return items;
  };
  return (
    <div className="default-model-picker" ref={wrapRef} onKeyDown={(event) => {
      if (open && event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        close();
      }
    }}>
      <ItemButton
        kind="trigger" className="field select" aria-haspopup="listbox" aria-expanded={open}
        aria-label={`Default model, ${defaultModel ? PROVIDER_LABELS[defaultModel.provider] + ", " : ""}${name}`}
        data-open={open} title={defaultModel ? `${PROVIDER_LABELS[defaultModel.provider]} · ${name}` : name}
        onClick={() => { if (open) close(); else { setQuery(""); show(); } }}
      >
        {defaultModel && <ProviderIcon provider={defaultModel.provider} />}
        <span className="select-value">{name}</span>
        <ChevronDown className="select-chevron" size={14} />
      </ItemButton>
      {open && (
        <ChoiceMenu wrapRef={wrapRef} align="end" label="Default model" items={options()} close={() => close()}
          search={{ placeholder: "Search models or providers", empty: loading ? "Loading models…" : "No models found", onQuery: setQuery }} />
      )}
    </div>
  );
}

export function ModelsSection({ settings, discovery, efforts, onChange }: {
  settings: ModelSettings;
  discovery: ReturnType<typeof useModelCatalog>;
  efforts: readonly ReasoningEffort[];
  onChange: Change;
}) {
  const { agents, models, load, refresh } = discovery;
  const { defaultModel, defaultEffort, hiddenModels } = settings;
  const catalogs = useMemo(() => PROVIDER_ORDER.flatMap((provider) => {
    const entry = models[provider];
    return entry && entry !== "loading" && "models" in entry
      ? [{ ...catalog(provider, entry.models, hiddenModels[provider]), effortSupported: entry.effortSupported }] : [];
  }), [models, hiddenModels]);
  if (agents === null) return <div className="settings-loading" role="status"><Loader2 className="spin" size={14} /> Finding providers…</div>;
  if (agents === "failed") return (
    <Row title="Couldn’t find providers">{() => <Button onClick={refresh}>Try again</Button>}</Row>
  );

  const levelsFor = (choice: ModelChoice): readonly ReasoningEffort[] => {
    const group = catalogs.find((item) => item.agent === choice.agent);
    return group?.effortSupported ? effortLevels(group.offered, choice.model) : [];
  };
  const source = catalogs.find((entry) => entry.agent === defaultModel?.provider);
  const model = source && defaultModel && findModel(source.offered, defaultModel.model);
  const selected = source && model ? { agent: source.agent, model } : undefined;
  const pending = defaultModel && models[defaultModel.provider] === "loading";
  const levels = selected ? levelsFor(selected) : efforts;
  const choices = !selected && defaultEffort && !levels.includes(defaultEffort) ? [...levels, defaultEffort] : levels;
  const pick = (choice: ModelChoice | null) => {
    const requested = choice?.effort ?? defaultEffort;
    onChange({
      defaultModel: choice && { provider: choice.agent, model: choice.model.id },
      defaultEffort: choice && requested && !levelsFor(choice).includes(requested) ? null : requested,
    });
  };
  const toggle = (provider: ProviderId, id: string, enabled: boolean) => {
    const next = { ...hiddenModels };
    const hidden = new Set(next[provider]);
    if (enabled) hidden.delete(id);
    else hidden.add(id);
    if (hidden.size) next[provider] = [...hidden];
    else delete next[provider];
    onChange({
      hiddenModels: next,
      ...(!enabled && selected?.agent === provider && selected.model.id === id ? { defaultModel: null } : {}),
    });
  };

  return (
    <section className="settings-section model-settings">
      <div className="settings-group">
        <Row title="Default model" hint={defaultModel && !selected && !pending ? "Unavailable. New chats use a fallback." : undefined}>
          {() => <DefaultPicker settings={settings} selected={selected} catalogs={catalogs}
            loading={Object.values(models).includes("loading")} onPick={pick} />}
        </Row>
        <Row title="Reasoning effort">
          {(label) => choices.length === 0 ? <span className="settings-note">Unavailable</span> : (
            <Select<ReasoningEffort | ""> {...label}
              value={defaultEffort && choices.includes(defaultEffort) ? defaultEffort : ""}
              options={[{ value: "", label: "Auto" }, ...choices.map((level) => ({ value: level, label: effortLabel(level) }))]}
              onChange={(value) => onChange({ defaultEffort: value || null })} />
          )}
        </Row>
      </div>
      <h3 className="settings-subhead">Providers</h3>
      {PROVIDER_ORDER.map((provider) => {
        const label = PROVIDER_LABELS[provider];
        const status = agents.find((entry) => entry.provider === provider);
        const entry = models[provider];
        const group = catalogs.find((item) => item.agent === provider);
        const title = <span className="model-provider-name"><ProviderIcon provider={provider} />{label}</span>;
        const list = group ? [...group.offered.primary, ...group.offered.more] : [];
        if (!group || !list.length) {
          return (
            <Row key={provider} title={title}>
              {() => entry && entry !== "loading" && "error" in entry ? (
                <Button size="sm" title={entry.error} aria-label={`Retry ${label}`} onClick={() => void load(provider)}>Retry</Button>
              ) : (
                <span className="model-status">{!status?.installed ? "Not installed" : !agentReady(status) ? "Signed out"
                  : entry === "loading" ? "Loading…" : "No models"}</span>
              )}
            </Row>
          );
        }
        const visible = new Set(modelsOf(group).map((item) => item.id));
        const tagged = mixesProviders(group.offered);
        return (
          <Disclosure key={provider} className="model-provider" title={title} hint={`${visible.size} of ${list.length} shown`}>
            <div className="settings-group model-picks">
              {list.map((item) => {
                const current = selected?.agent === provider && selected.model.id === item.id;
                return (
                  <Row key={item.id} title={modelName(item)} hint={tagged ? item.provider : undefined}>
                    {(label) => <Toggle {...label} checked={visible.has(item.id)}
                      title={current ? "Hiding the default switches new chats to Automatic" : item.id}
                      onChange={(shown) => toggle(provider, item.id, shown)} />}
                  </Row>
                );
              })}
            </div>
          </Disclosure>
        );
      })}
    </section>
  );
}
