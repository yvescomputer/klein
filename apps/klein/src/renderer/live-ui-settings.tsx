// Settings › Appearance › Live UI: what agents (or the user) added to Klein's
// interface, at a glance. Pause it all, undo the last change, install a
// starter, and turn on, edit, run or remove each element; the editor writes
// through the same validation an agent's klein-ui tools do.

import { useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  AppWindow,
  Check,
  Command,
  FolderOpen,
  LayoutPanelLeft,
  MousePointerClick,
  Palette,
  PanelTop,
  Pencil,
  Play,
  Plus,
  Trash2,
  Undo2,
  X,
} from "./icons/index.js";
import type { KleinIcon } from "./icons/index.js";
import { Button, Disclosure, IconButton, Segmented, TextArea, TextField, Toggle } from "./controls.js";
import { Dialog } from "./dialog.js";
import {
  LIVE_UI_STARTERS,
  UI_BANNER_SLOTS,
  UI_BUTTON_SLOTS,
  UI_ICON_NAMES,
  UI_KLEIN_COMMANDS,
  UI_SURFACE_KINDS,
  UI_WIDGET_SLOTS,
  isUiSurfaceId,
  type LiveUiStarter,
  type LiveUiState,
  type UiAction,
  type UiSurface,
  type UiSurfaceInput,
  type UiSurfaceKind,
} from "../shared/live-ui.js";
import { LiveUiIcon } from "./live-ui-icons.js";
import { liveUiApi, originOf, quietly } from "./live-ui.js";
import type { UiActionRunner } from "./live-ui-frame.js";
import { ConfirmDialog } from "./menu.js";
import { Select, type SelectOption } from "./select.js";
import { keysFor } from "./shortcuts.js";

export const KIND_LABELS: Record<UiSurfaceKind, string> = {
  style: "Style",
  button: "Button",
  modal: "Modal",
  banner: "Banner",
  widget: "Widget",
  command: "Command",
};

const KIND_ICONS: Record<UiSurfaceKind, KleinIcon> = {
  style: Palette,
  button: MousePointerClick,
  modal: AppWindow,
  banner: PanelTop,
  widget: LayoutPanelLeft,
  command: Command,
};

const SLOT_LABELS: Record<string, string> = {
  toolbar: "Toolbar",
  "sidebar-nav": "Sidebar",
  composer: "Composer",
  floating: "Floating",
  top: "Top",
  bottom: "Bottom",
  "sidebar-top": "Sidebar top",
  "side-panel": "Side panel",
};

/** Main's errors arrive wrapped by Electron's invoke; the reason is the last part. */
function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "");
}

function surfaceIcon(surface: UiSurface): string | undefined {
  return "icon" in surface ? surface.icon : undefined;
}

function surfaceSlot(surface: UiSurface): string | undefined {
  return "slot" in surface ? surface.slot : undefined;
}

/** What a row's Run button does: open a dialog, or run a button's or command's action. */
function runOf(surface: UiSurface): { label: string; action: UiAction } | undefined {
  if (surface.kind === "modal") return { label: "Open", action: { type: "open-modal", modalId: surface.id } };
  if (surface.kind === "button" || surface.kind === "command") return { label: "Run", action: surface.action };
  return undefined;
}

function starterInstalled(starter: LiveUiStarter, state: LiveUiState): boolean {
  return starter.surfaces.every((input) => state.surfaces.some((surface) => surface.id === input.id));
}

export function LiveUiSection({
  liveUi,
  onAction,
  shielded = false,
}: {
  liveUi: LiveUiState;
  onAction: UiActionRunner;
  /** Klein is asking the user something (an approval, a confirm): nothing custom runs meanwhile. */
  shielded?: boolean;
}) {
  // Paused or shielded: elements can still be managed, but not run.
  const blocked = liveUi.suspended || shielded;
  const [editing, setEditing] = useState<UiSurface | "new" | null>(null);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pauseId = useId();
  const api = liveUiApi();
  const active = liveUi.surfaces.filter((surface) => surface.enabled).length;
  const total = liveUi.surfaces.length;
  const surfaces = useMemo(
    () => [...liveUi.surfaces].sort((a, b) => UI_SURFACE_KINDS.indexOf(a.kind) - UI_SURFACE_KINDS.indexOf(b.kind) || a.order - b.order || a.createdAt - b.createdAt),
    [liveUi.surfaces],
  );
  const attempt = (promise: Promise<unknown> | undefined) => {
    setError(null);
    void promise?.catch((failure: unknown) => setError(reason(failure)));
  };

  return (
    <Disclosure
      className="live-ui-settings"
      title="Live UI"
      hint={liveUi.suspended ? "Paused" : total === 0 ? "No custom elements" : `${active} of ${total} on`}
    >
      <div className="live-ui-settings-tools">
        {liveUi.undoCount > 0 && (
          <Button size="sm" onClick={() => attempt(api?.undo())} title="Undo the last change to custom UI">
            <Undo2 size={14} />
            Undo
          </Button>
        )}
        <Button size="sm" onClick={() => quietly(api?.openFolder())} title="Open the folder Live UI is saved in">
          <FolderOpen size={14} />
          Open folder
        </Button>
        {total > 0 && (
          <Button size="sm" variant="danger-ghost" onClick={() => setResetting(true)}>
            Remove all…
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={() => setEditing("new")}>
          <Plus size={14} />
          Add element…
        </Button>
      </div>
      <p className="live-ui-settings-note">
        Agents can restyle Klein and add buttons, dialogs, banners and widgets with the klein-ui tools. Everything they add shows up here.
      </p>

      <div className="settings-group">
        <div className="settings-row">
          <div className="settings-label">
            <span id={`${pauseId}-title`}>Pause all custom UI</span>
            <small id={`${pauseId}-hint`}>
              Hides every custom style and element without removing them. {keysFor("toggle-live-ui")}
            </small>
          </div>
          <div className="settings-control live-ui-settings-control">
            <Toggle
              checked={liveUi.suspended}
              aria-describedby={`${pauseId}-hint`}
              aria-labelledby={`${pauseId}-title`}
              onChange={(paused) => attempt(api?.setSuspended(paused))}
            />
          </div>
        </div>
      </div>

      <h4 className="settings-subhead">Starters</h4>
      <div className="live-ui-starters">
        {LIVE_UI_STARTERS.map((starter) => {
          const installed = starterInstalled(starter, liveUi);
          const modal = starter.surfaces.find((surface) => surface.kind === "modal");
          return (
            <div className="live-ui-starter" data-installed={installed ? "true" : undefined} key={starter.id}>
              <span className="live-ui-starter-icon">
                <LiveUiIcon icon={starter.icon} size={16} />
              </span>
              <span className="live-ui-starter-name">{starter.name}</span>
              <span className="live-ui-starter-blurb">{starter.description}</span>
              <span className="live-ui-starter-actions">
                {installed ? (
                  <>
                    <span className="live-ui-starter-done">
                      <Check size={12} />
                      Installed
                    </span>
                    {modal !== undefined && (
                      <Button
                        size="sm"
                        disabled={blocked}
                        onClick={() => onAction({ type: "open-modal", modalId: modal.id })}
                        title={blocked ? "Not while custom UI is paused or Klein is waiting on you" : undefined}
                      >
                        Open
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => {
                        setError(null);
                        void starter.surfaces
                          .reduce<Promise<unknown>>((chain, surface) => chain.then(() => api?.remove(surface.id)), Promise.resolve())
                          .catch((failure: unknown) => setError(reason(failure)));
                      }}
                    >
                      Remove
                    </Button>
                  </>
                ) : (
                  <Button size="sm" onClick={() => attempt(api?.applyBundle([...starter.surfaces]))}>
                    Install
                  </Button>
                )}
              </span>
            </div>
          );
        })}
      </div>

      <h4 className="settings-subhead">Elements</h4>
      {error !== null && (
        <p className="dialog-error live-ui-settings-error" role="alert">
          {error}
        </p>
      )}
      {surfaces.length === 0 ? (
        <div className="settings-empty live-ui-empty">
          <span>Ask an agent to add something to Klein, install a starter, or add an element yourself.</span>
        </div>
      ) : (
        <div className="settings-group live-ui-surfaces" data-suspended={liveUi.suspended ? "true" : undefined}>
          {surfaces.map((surface) => (
            <SurfaceRow
              key={surface.id}
              runnable={!blocked}
              surface={surface}
              onEdit={() => setEditing(surface)}
              onRemove={() => attempt(api?.remove(surface.id))}
              onRun={onAction}
              onToggle={(enabled) => attempt(api?.toggle(surface.id, enabled))}
            />
          ))}
        </div>
      )}

      {editing !== null && (
        <LiveUiEditorDialog
          liveUi={liveUi}
          {...(editing !== "new" ? { surface: editing } : {})}
          onClose={() => setEditing(null)}
        />
      )}
      {resetting && (
        <ConfirmDialog
          body={`All ${total} custom element${total === 1 ? "" : "s"} and styles are removed. Undo brings them back.`}
          confirmLabel="Remove all"
          danger
          title="Remove all custom UI?"
          onClose={() => setResetting(false)}
          onConfirm={() => attempt(api?.reset())}
        />
      )}
    </Disclosure>
  );
}

function SurfaceRow({
  surface,
  runnable,
  onEdit,
  onRemove,
  onRun,
  onToggle,
}: {
  surface: UiSurface;
  /** False while custom UI is paused or shielded: Run waits. */
  runnable: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onRun: UiActionRunner;
  onToggle: (enabled: boolean) => void;
}) {
  const id = useId();
  const KindIcon = KIND_ICONS[surface.kind];
  const icon = surfaceIcon(surface);
  const slot = surfaceSlot(surface);
  const run = runOf(surface);
  return (
    <div className="settings-row live-ui-surface" data-enabled={surface.enabled ? "true" : "false"}>
      <span className="live-ui-surface-icon">{icon !== undefined ? <LiveUiIcon icon={icon} size={16} /> : <KindIcon size={16} />}</span>
      <div className="settings-label live-ui-surface-label">
        <span id={`${id}-name`}>{surface.name}</span>
        <small>
          <span className="live-ui-chip">{KIND_LABELS[surface.kind]}</span>
          {slot !== undefined && <span className="live-ui-chip">{SLOT_LABELS[slot] ?? slot}</span>}
          {surface.description !== undefined ? (
            <span className="live-ui-surface-desc">{surface.description}</span>
          ) : (
            <code className="live-ui-surface-id">{surface.id}</code>
          )}
        </small>
      </div>
      <div className="live-ui-surface-actions">
        {run !== undefined && (
          <IconButton
            size="sm"
            aria-label={`${run.label} ${surface.name}`}
            disabled={!surface.enabled || !runnable}
            // The element's own action, so it asks first like the element would.
            onClick={() => onRun(run.action, originOf(surface))}
            title={runnable ? run.label : `${run.label}: not while custom UI is paused or Klein is waiting on you`}
          >
            <Play size={14} />
          </IconButton>
        )}
        <IconButton size="sm" aria-label={`Edit ${surface.name}`} onClick={onEdit} title="Edit">
          <Pencil size={14} />
        </IconButton>
        <IconButton danger size="sm" aria-label={`Remove ${surface.name}`} onClick={onRemove} title="Remove">
          <Trash2 size={14} />
        </IconButton>
        <Toggle checked={surface.enabled} aria-labelledby={`${id}-name`} onChange={onToggle} />
      </div>
    </div>
  );
}

// ---- editor ------------------------------------------------------------------------------------

export type ActionKind =
  | "open-modal"
  | "close-modal"
  | "toggle-style"
  | "toggle-surface"
  | "send-prompt"
  | "run-command"
  | "klein-command"
  | "open-url"
  | "notify"
  | "copy"
  | "set-theme"
  | "json";

const ACTION_OPTIONS: SelectOption<ActionKind>[] = [
  { value: "open-modal", label: "Open a modal" },
  { value: "toggle-style", label: "Toggle a style" },
  { value: "toggle-surface", label: "Show or hide an element" },
  { value: "send-prompt", label: "Write a prompt" },
  { value: "run-command", label: "Run a shell command" },
  { value: "klein-command", label: "Klein command" },
  { value: "open-url", label: "Open a link" },
  { value: "notify", label: "Show a notice" },
  { value: "copy", label: "Copy text" },
  { value: "set-theme", label: "Switch light or dark" },
  { value: "close-modal", label: "Close the modal" },
  { value: "json", label: "Custom (JSON)" },
];

export interface ActionDraft {
  kind: ActionKind;
  value: string;
  submit: boolean;
  json: string;
}

function actionDraft(action: UiAction | undefined): ActionDraft {
  const json = action !== undefined ? JSON.stringify(action, null, 2) : "";
  const base = { submit: false, json };
  if (action === undefined) return { ...base, kind: "open-modal", value: "" };
  switch (action.type) {
    case "open-modal":
      return { ...base, kind: action.type, value: action.modalId };
    case "close-modal":
      return { ...base, kind: action.type, value: "" };
    case "toggle-style":
      return { ...base, kind: action.type, value: action.styleId };
    case "toggle-surface":
      return { ...base, kind: action.type, value: action.surfaceId };
    case "send-prompt":
      return { ...base, kind: action.type, value: action.prompt, submit: action.submit === true };
    case "run-command":
    case "klein-command":
      return { ...base, kind: action.type, value: action.command };
    case "open-url":
      return { ...base, kind: action.type, value: action.url };
    case "notify":
      return { ...base, kind: action.type, value: action.message };
    case "copy":
      return { ...base, kind: action.type, value: action.text };
    case "set-theme":
      return action.colorTheme === undefined && action.mode !== undefined
        ? { ...base, kind: action.type, value: action.mode }
        : { ...base, kind: "json", value: "" };
    default:
      return { ...base, kind: "json", value: "" };
  }
}

function actionFrom(draft: ActionDraft): unknown {
  const value = draft.value.trim();
  switch (draft.kind) {
    case "open-modal":
      return { type: "open-modal", modalId: value };
    case "close-modal":
      return { type: "close-modal" };
    case "toggle-style":
      return { type: "toggle-style", styleId: value };
    case "toggle-surface":
      return { type: "toggle-surface", surfaceId: value };
    case "send-prompt":
      return { type: "send-prompt", prompt: draft.value, ...(draft.submit ? { submit: true } : {}) };
    case "run-command":
      return { type: "run-command", command: value };
    case "klein-command":
      return { type: "klein-command", command: value };
    case "open-url":
      return { type: "open-url", url: value };
    case "notify":
      return { type: "notify", message: value };
    case "copy":
      return { type: "copy", text: draft.value };
    case "set-theme":
      return { type: "set-theme", mode: value };
    case "json":
      return JSON.parse(draft.json) as unknown;
  }
}

/** One record for every kind's fields, so switching kinds keeps what was typed in the shared ones. */
interface Draft {
  kind: UiSurfaceKind;
  id: string;
  name: string;
  icon: string;
  slot: string;
  label: string;
  title: string;
  subtitle: string;
  tooltip: string;
  variant: string;
  iconOnly: boolean;
  size: string;
  tokens: string;
  css: string;
  html: string;
  body: string;
  /** A structured modal's fields and buttons, as JSON. */
  extra: string;
  text: string;
  subtext: string;
  tone: string;
  dismissible: boolean;
  position: string;
  width: string;
  collapsible: boolean;
  hint: string;
  keywords: string;
  contentMode: "text" | "html";
  action: ActionDraft;
}

function draftOf(surface: UiSurface | undefined): Draft {
  const draft: Draft = {
    kind: surface?.kind ?? "button",
    id: surface?.id ?? "",
    name: surface?.name ?? "",
    icon: (surface !== undefined ? surfaceIcon(surface) : undefined) ?? "",
    slot: (surface !== undefined ? surfaceSlot(surface) : undefined) ?? "",
    label: "",
    title: "",
    subtitle: "",
    tooltip: "",
    variant: "default",
    iconOnly: false,
    size: "medium",
    tokens: "",
    css: "",
    html: "",
    body: "",
    extra: "",
    text: "",
    subtext: "",
    tone: "neutral",
    dismissible: false,
    position: "bottom-right",
    width: "",
    collapsible: false,
    hint: "",
    keywords: "",
    contentMode: "text",
    action: actionDraft(undefined),
  };
  if (surface === undefined) return draft;
  switch (surface.kind) {
    case "style":
      draft.tokens = Object.entries(surface.tokens ?? {})
        .map(([key, value]) => `${key}: ${value}`)
        .join("\n");
      draft.css = surface.css ?? "";
      break;
    case "button":
      draft.label = surface.label;
      draft.tooltip = surface.tooltip ?? "";
      draft.variant = surface.variant ?? "default";
      draft.iconOnly = surface.iconOnly === true;
      draft.action = actionDraft(surface.action);
      break;
    case "modal":
      draft.title = surface.title;
      draft.subtitle = surface.subtitle ?? "";
      draft.size = surface.size ?? "medium";
      if (surface.content.kind === "html") {
        draft.contentMode = "html";
        draft.html = surface.content.html;
      } else {
        draft.body = surface.content.body ?? "";
        const { fields, buttons } = surface.content;
        if (fields !== undefined || buttons !== undefined) {
          draft.extra = JSON.stringify({ ...(fields !== undefined ? { fields } : {}), ...(buttons !== undefined ? { buttons } : {}) }, null, 2);
        }
      }
      break;
    case "banner":
      draft.text = surface.text;
      draft.subtext = surface.subtext ?? "";
      draft.tone = surface.tone ?? "neutral";
      draft.dismissible = surface.dismissible === true;
      draft.html = surface.html ?? "";
      draft.contentMode = surface.html !== undefined ? "html" : "text";
      break;
    case "widget":
      draft.title = surface.title;
      draft.position = surface.position ?? "bottom-right";
      draft.width = surface.width !== undefined ? String(surface.width) : "";
      draft.collapsible = surface.collapsible === true;
      if (surface.content.kind === "html") {
        draft.contentMode = "html";
        draft.html = surface.content.html;
      } else {
        draft.body = surface.content.body ?? "";
        const { stats, items, buttons } = surface.content;
        if (stats !== undefined || items !== undefined || buttons !== undefined) {
          draft.extra = JSON.stringify(
            { ...(stats !== undefined ? { stats } : {}), ...(items !== undefined ? { items } : {}), ...(buttons !== undefined ? { buttons } : {}) },
            null,
            2,
          );
        }
      }
      break;
    case "command":
      draft.label = surface.label;
      draft.hint = surface.hint ?? "";
      draft.keywords = surface.keywords ?? "";
      draft.action = actionDraft(surface.action);
      break;
  }
  return draft;
}

function slugOf(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/** The slots a kind offers; the editor shows the first until one is picked. */
function slotsOf(kind: UiSurfaceKind): readonly string[] {
  return kind === "button" ? UI_BUTTON_SLOTS : kind === "banner" ? UI_BANNER_SLOTS : kind === "widget" ? UI_WIDGET_SLOTS : [];
}

function slotFor(draft: Draft): string {
  const slots = slotsOf(draft.kind);
  return slots.includes(draft.slot) ? draft.slot : (slots[0] ?? "");
}

function parseTokens(text: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim().replace(/;$/, "");
    if (trimmed === "") continue;
    const colon = trimmed.indexOf(":");
    if (colon < 0) throw new Error(`"${trimmed}" isn't a token: write --name: value.`);
    tokens[trimmed.slice(0, colon).trim()] = trimmed.slice(colon + 1).trim();
  }
  return tokens;
}

function parseExtra(text: string): Record<string, unknown> {
  if (text.trim() === "") return {};
  const parsed = JSON.parse(text) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The JSON must be an object.");
  return parsed as Record<string, unknown>;
}

/** The input main validates (validateSurface), from the editor's fields. */
function inputOf(draft: Draft, existing: UiSurface | undefined): UiSurfaceInput {
  const id = draft.id.trim();
  if (!isUiSurfaceId(id)) throw new Error("The id takes lowercase letters, digits, - and _, and starts with a letter or digit.");
  const name = draft.name.trim() || draft.title.trim() || draft.label.trim() || id;
  const base: Record<string, unknown> = {
    id,
    kind: draft.kind,
    name,
    ...(existing?.kind === draft.kind && existing.description !== undefined ? { description: existing.description } : {}),
    ...(existing?.tags !== undefined ? { tags: existing.tags } : {}),
    ...(existing !== undefined ? { enabled: existing.enabled, order: existing.order } : {}),
  };
  const icon = draft.icon.trim() !== "" ? { icon: draft.icon.trim() } : {};
  let input: Record<string, unknown>;
  switch (draft.kind) {
    case "style":
      input = { ...base, tokens: parseTokens(draft.tokens), ...(draft.css.trim() !== "" ? { css: draft.css } : {}) };
      break;
    case "button":
      input = {
        ...base,
        ...icon,
        slot: slotFor(draft),
        label: draft.label.trim() || name,
        ...(draft.tooltip.trim() !== "" ? { tooltip: draft.tooltip.trim() } : {}),
        ...(draft.variant !== "default" ? { variant: draft.variant } : {}),
        ...(draft.iconOnly ? { iconOnly: true } : {}),
        ...(existing?.kind === "button" && existing.activeWhenStyleId !== undefined ? { activeWhenStyleId: existing.activeWhenStyleId } : {}),
        ...(existing?.kind === "button" && existing.activeWhenSurfaceId !== undefined ? { activeWhenSurfaceId: existing.activeWhenSurfaceId } : {}),
        ...(existing?.kind === "button" && existing.badge !== undefined ? { badge: existing.badge } : {}),
        action: actionFrom(draft.action),
      };
      break;
    case "modal":
      input = {
        ...base,
        ...icon,
        title: draft.title.trim() || name,
        ...(draft.subtitle.trim() !== "" ? { subtitle: draft.subtitle.trim() } : {}),
        size: draft.size,
        content:
          draft.contentMode === "html"
            ? {
                kind: "html",
                html: draft.html,
                ...(existing?.kind === "modal" && existing.content.kind === "html" && existing.content.height !== undefined
                  ? { height: existing.content.height }
                  : {}),
              }
            : { kind: "structured", ...(draft.body.trim() !== "" ? { body: draft.body } : {}), ...parseExtra(draft.extra) },
      };
      break;
    case "banner":
      input = {
        ...base,
        ...icon,
        slot: slotFor(draft),
        text: draft.text.trim() || name,
        ...(draft.subtext.trim() !== "" ? { subtext: draft.subtext.trim() } : {}),
        tone: draft.tone,
        ...(draft.dismissible ? { dismissible: true } : {}),
        ...(existing?.kind === "banner" && existing.actions !== undefined ? { actions: existing.actions } : {}),
        ...(draft.contentMode === "html" && draft.html.trim() !== "" ? { html: draft.html } : {}),
        ...(existing?.kind === "banner" && existing.height !== undefined ? { height: existing.height } : {}),
      };
      break;
    case "widget": {
      const width = Number(draft.width);
      input = {
        ...base,
        ...icon,
        slot: slotFor(draft),
        title: draft.title.trim() || name,
        ...(slotFor(draft) === "floating" ? { position: draft.position } : {}),
        ...(draft.width.trim() !== "" && Number.isFinite(width) ? { width } : {}),
        ...(existing?.kind === "widget" && existing.height !== undefined ? { height: existing.height } : {}),
        ...(draft.collapsible ? { collapsible: true } : {}),
        ...(existing?.kind === "widget" && existing.collapsed === true ? { collapsed: true } : {}),
        content:
          draft.contentMode === "html"
            ? { kind: "html", html: draft.html }
            : { kind: "structured", ...(draft.body.trim() !== "" ? { body: draft.body } : {}), ...parseExtra(draft.extra) },
      };
      break;
    }
    case "command":
      input = {
        ...base,
        label: draft.label.trim() || name,
        ...(draft.hint.trim() !== "" ? { hint: draft.hint.trim() } : {}),
        ...(draft.keywords.trim() !== "" ? { keywords: draft.keywords.trim() } : {}),
        action: actionFrom(draft.action),
      };
      break;
  }
  // Checked in full by main, as an agent's would be.
  return input as unknown as UiSurfaceInput;
}

function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="live-ui-editor-field" data-wide={wide ? "true" : undefined}>
      <label className="live-ui-field-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint !== undefined && <small className="live-ui-field-hint">{hint}</small>}
    </div>
  );
}

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="live-ui-editor-switch">
      <span id={id}>{label}</span>
      <Toggle checked={checked} aria-labelledby={id} onChange={onChange} />
    </div>
  );
}

function options(values: readonly string[], labels: Record<string, string> = {}): SelectOption<string>[] {
  return values.map((value) => ({ value, label: labels[value] ?? value.charAt(0).toUpperCase() + value.slice(1) }));
}

/**
 * What a picker-style action chooses from; undefined for actions typed in. A
 * target that no longer exists stays on the list, marked missing, so editing
 * something else never quietly points the action at another element.
 */
export function choicesFor(kind: ActionKind, liveUi: LiveUiState, current = ""): SelectOption<string>[] | undefined {
  const ids = (only?: UiSurfaceKind) => {
    const found = liveUi.surfaces
      .filter((surface) => only === undefined || surface.kind === only)
      .map((surface) => ({ value: surface.id, label: surface.name }));
    return current !== "" && !found.some((choice) => choice.value === current)
      ? [{ value: current, label: `${current} (missing)` }, ...found]
      : found;
  };
  switch (kind) {
    case "open-modal":
      return ids("modal");
    case "toggle-style":
      return ids("style");
    case "toggle-surface":
      return ids();
    case "klein-command":
      return options(UI_KLEIN_COMMANDS);
    case "set-theme":
      return options(["system", "light", "dark"]);
    default:
      return undefined;
  }
}

/** A picker shows its first choice until another is picked: that's the value it means. */
export function settledAction(draft: ActionDraft, liveUi: LiveUiState): ActionDraft {
  const choices = choicesFor(draft.kind, liveUi, draft.value);
  const first = choices?.[0];
  if (first === undefined || choices!.some((choice) => choice.value === draft.value)) return draft;
  return { ...draft, value: first.value };
}

const ICON_OPTIONS: SelectOption<string>[] = [{ value: "", label: "None" }, ...UI_ICON_NAMES.map((name) => ({ value: name, label: name }))];

function ActionEditor({
  draft,
  liveUi,
  onChange,
}: {
  draft: ActionDraft;
  liveUi: LiveUiState;
  onChange: (next: ActionDraft) => void;
}) {
  const set = (patch: Partial<ActionDraft>) => onChange({ ...draft, ...patch });
  const choices = choicesFor(draft.kind, liveUi, draft.value);
  const shown = settledAction(draft, liveUi).value;
  const EMPTY: Partial<Record<ActionKind, string>> = {
    "open-modal": "No modals yet: add one first.",
    "toggle-style": "No styles yet: add one first.",
    "toggle-surface": "Nothing to show or hide yet.",
  };
  let param: ReactNode = null;
  switch (draft.kind) {
    case "open-modal":
    case "toggle-style":
    case "toggle-surface":
    case "klein-command":
    case "set-theme":
      param =
        choices === undefined || choices.length === 0 ? (
          <span className="live-ui-editor-empty">{EMPTY[draft.kind] ?? ""}</span>
        ) : (
          <Select<string>
            aria-label="Target"
            className="live-ui-select"
            options={choices}
            value={shown}
            onChange={(value) => set({ value })}
          />
        );
      break;
    case "send-prompt":
      param = (
        <>
          <TextArea
            aria-label="Prompt"
            className="live-ui-textarea"
            onChange={(event) => set({ value: event.target.value })}
            placeholder="Summarize what changed today…"
            rows={3}
            value={draft.value}
          />
          <Switch checked={draft.submit} label="Send it right away" onChange={(submit) => set({ submit })} />
        </>
      );
      break;
    case "copy":
      param = (
        <TextArea
          aria-label="Text to copy"
          className="live-ui-textarea"
          onChange={(event) => set({ value: event.target.value })}
          rows={3}
          value={draft.value}
        />
      );
      break;
    case "json":
      param = (
        <TextArea
          aria-label="Action JSON"
          className="live-ui-textarea live-ui-code"
          onChange={(event) => set({ json: event.target.value })}
          placeholder={'{ "type": "sequence", "actions": [ … ] }'}
          rows={5}
          spellCheck={false}
          value={draft.json}
        />
      );
      break;
    case "close-modal":
      break;
    default: {
      const placeholder = { "run-command": "pnpm test", "open-url": "https://…", notify: "Done!" }[draft.kind] ?? "";
      param = (
        <TextField
          aria-label="Value"
          onChange={(event) => set({ value: event.target.value })}
          placeholder={placeholder}
          spellCheck={false}
          type="text"
          value={draft.value}
        />
      );
    }
  }
  return (
    <div className="live-ui-editor-action">
      <Select<ActionKind>
        aria-label="When clicked"
        className="live-ui-select"
        options={ACTION_OPTIONS}
        value={draft.kind}
        onChange={(kind) => onChange({ ...draft, kind, value: kind === draft.kind ? draft.value : "" })}
      />
      {param}
    </div>
  );
}

export function LiveUiEditorDialog({
  liveUi,
  surface,
  onClose,
}: {
  liveUi: LiveUiState;
  surface?: UiSurface;
  onClose: () => void;
}) {
  const titleId = useId();
  const [draft, setDraft] = useState<Draft>(() => draftOf(surface));
  const [idTouched, setIdTouched] = useState(surface !== undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editing = surface !== undefined;
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const setName = (name: string) => set({ name, ...(!idTouched ? { id: slugOf(name) } : {}) });
  const taken = !editing && liveUi.surfaces.some((entry) => entry.id === draft.id.trim());

  const save = () => {
    let input: UiSurfaceInput;
    try {
      if (taken) throw new Error(`"${draft.id}" is already used by another element.`);
      input = inputOf({ ...draft, action: settledAction(draft.action, liveUi) }, surface);
    } catch (failure) {
      setError(reason(failure));
      return;
    }
    const api = liveUiApi();
    if (api === undefined) return;
    setSaving(true);
    setError(null);
    api.upsert(input).then(
      () => onClose(),
      (failure: unknown) => {
        setSaving(false);
        setError(reason(failure));
      },
    );
  };

  const slots = slotsOf(draft.kind);
  const slotValue = slotFor(draft);
  const hasContent = draft.kind === "modal" || draft.kind === "widget" || draft.kind === "banner";

  return (
    <Dialog aria-labelledby={titleId} className="live-ui-editor" onClose={onClose}>
      <header className="live-ui-modal-head">
        <div className="live-ui-modal-titles">
          <h2 className="live-ui-modal-title" id={titleId}>
            {editing ? `Edit ${surface.name}` : "Add element"}
          </h2>
          <p className="live-ui-modal-subtitle">Changes apply to Klein as soon as you save.</p>
        </div>
        <IconButton aria-label="Close" onClick={onClose} title="Close">
          <X size={16} />
        </IconButton>
      </header>
      <form
        className="live-ui-editor-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="dialog-scroll live-ui-editor-scroll">
          <Segmented
            aria-label="Kind"
            className="live-ui-kinds"
            value={draft.kind}
            options={UI_SURFACE_KINDS.map((kind) => {
              const KindIcon = KIND_ICONS[kind];
              return {
                value: kind,
                label: <><KindIcon size={12} />{KIND_LABELS[kind]}</>,
                disabled: editing && draft.kind !== kind,
              };
            })}
            onChange={(kind) => set({ kind, slot: "" })}
          />

          <div className="live-ui-editor-grid">
            <Field label="Name">
              {(id) => (
                <TextField autoFocus id={id} onChange={(event) => setName(event.target.value)} placeholder="Focus timer" type="text" value={draft.name} />
              )}
            </Field>
            <Field label="Id" {...(taken ? { hint: "Already used by another element." } : {})}>
              {(id) => (
                <TextField
                  aria-invalid={taken || (draft.id !== "" && !isUiSurfaceId(draft.id))}
                  className="live-ui-code"
                  id={id}
                  onChange={(event) => {
                    setIdTouched(true);
                    set({ id: event.target.value });
                  }}
                  placeholder="focus-timer"
                  readOnly={editing}
                  spellCheck={false}
                  type="text"
                  value={draft.id}
                />
              )}
            </Field>

            {draft.kind !== "style" && draft.kind !== "command" && (
              <Field label="Icon">
                {() => (
                  <Select<string>
                    aria-label="Icon"
                    className="live-ui-select"
                    options={
                      draft.icon !== "" && !(UI_ICON_NAMES as readonly string[]).includes(draft.icon)
                        ? [...ICON_OPTIONS, { value: draft.icon, label: draft.icon }]
                        : ICON_OPTIONS
                    }
                    value={draft.icon}
                    onChange={(icon) => set({ icon })}
                  />
                )}
              </Field>
            )}
            {slots.length > 0 && (
              <Field label="Where">
                {() => (
                  <Select<string>
                    aria-label="Where"
                    className="live-ui-select"
                    options={options(slots, SLOT_LABELS)}
                    value={slotValue}
                    onChange={(slot) => set({ slot })}
                  />
                )}
              </Field>
            )}

            {draft.kind === "style" && (
              <>
                <Field hint="One per line, e.g. --accent: #e5484d" label="Tokens" wide>
                  {(id) => (
                    <TextArea
                      className="live-ui-textarea live-ui-code"
                      id={id}
                      onChange={(event) => set({ tokens: event.target.value })}
                      placeholder={"--accent: #e5484d\n--column: 860px"}
                      rows={4}
                      spellCheck={false}
                      value={draft.tokens}
                    />
                  )}
                </Field>
                <Field hint="Any selector in Klein's window. External url() and @import are blocked." label="CSS" wide>
                  {(id) => (
                    <TextArea
                      className="live-ui-textarea live-ui-code"
                      id={id}
                      onChange={(event) => set({ css: event.target.value })}
                      placeholder=".thread-inner { line-height: 1.6; }"
                      rows={7}
                      spellCheck={false}
                      value={draft.css}
                    />
                  )}
                </Field>
              </>
            )}

            {(draft.kind === "button" || draft.kind === "command") && (
              <Field label="Label">
                {(id) => <TextField id={id} onChange={(event) => set({ label: event.target.value })} type="text" value={draft.label} />}
              </Field>
            )}
            {draft.kind === "button" && (
              <>
                <Field label="Tooltip">
                  {(id) => <TextField id={id} onChange={(event) => set({ tooltip: event.target.value })} type="text" value={draft.tooltip} />}
                </Field>
                <Field label="Look">
                  {() => (
                    <Select<string>
                      aria-label="Look"
                      className="live-ui-select"
                      options={options(["default", "ghost", "primary", "accent", "danger"])}
                      value={draft.variant}
                      onChange={(variant) => set({ variant })}
                    />
                  )}
                </Field>
                <Switch checked={draft.iconOnly} label="Icon only" onChange={(iconOnly) => set({ iconOnly })} />
              </>
            )}
            {draft.kind === "command" && (
              <>
                <Field label="Hint">
                  {(id) => <TextField id={id} onChange={(event) => set({ hint: event.target.value })} type="text" value={draft.hint} />}
                </Field>
                <Field label="Keywords">
                  {(id) => <TextField id={id} onChange={(event) => set({ keywords: event.target.value })} type="text" value={draft.keywords} />}
                </Field>
              </>
            )}
            {(draft.kind === "button" || draft.kind === "command") && (
              <Field label="When clicked" wide>
                {() => <ActionEditor draft={draft.action} liveUi={liveUi} onChange={(action) => set({ action })} />}
              </Field>
            )}

            {(draft.kind === "modal" || draft.kind === "widget") && (
              <Field label="Title">
                {(id) => <TextField id={id} onChange={(event) => set({ title: event.target.value })} type="text" value={draft.title} />}
              </Field>
            )}
            {draft.kind === "modal" && (
              <>
                <Field label="Subtitle">
                  {(id) => <TextField id={id} onChange={(event) => set({ subtitle: event.target.value })} type="text" value={draft.subtitle} />}
                </Field>
                <Field label="Size">
                  {() => (
                    <Select<string>
                      aria-label="Size"
                      className="live-ui-select"
                      options={options(["compact", "medium", "wide"])}
                      value={draft.size}
                      onChange={(size) => set({ size })}
                    />
                  )}
                </Field>
              </>
            )}
            {draft.kind === "widget" && (
              <>
                {slotValue === "floating" && (
                  <Field label="Corner">
                    {() => (
                      <Select<string>
                        aria-label="Corner"
                        className="live-ui-select"
                        options={options(["bottom-right", "bottom-left", "top-right"], {
                          "bottom-right": "Bottom right",
                          "bottom-left": "Bottom left",
                          "top-right": "Top right",
                        })}
                        value={draft.position}
                        onChange={(position) => set({ position })}
                      />
                    )}
                  </Field>
                )}
                {slotValue === "floating" && (
                  <Field label="Width">
                    {(id) => (
                      <TextField
                        id={id}
                        max={560}
                        min={220}
                        onChange={(event) => set({ width: event.target.value })}
                        placeholder="280"
                        type="number"
                        value={draft.width}
                      />
                    )}
                  </Field>
                )}
                <Switch checked={draft.collapsible} label="Collapsible" onChange={(collapsible) => set({ collapsible })} />
              </>
            )}
            {draft.kind === "banner" && (
              <>
                <Field label="Text">
                  {(id) => <TextField id={id} onChange={(event) => set({ text: event.target.value })} type="text" value={draft.text} />}
                </Field>
                <Field label="Detail">
                  {(id) => <TextField id={id} onChange={(event) => set({ subtext: event.target.value })} type="text" value={draft.subtext} />}
                </Field>
                <Field label="Tone">
                  {() => (
                    <Select<string>
                      aria-label="Tone"
                      className="live-ui-select"
                      options={options(["neutral", "accent", "success", "warning", "danger"])}
                      value={draft.tone}
                      onChange={(tone) => set({ tone })}
                    />
                  )}
                </Field>
                <Switch checked={draft.dismissible} label="Can be dismissed" onChange={(dismissible) => set({ dismissible })} />
              </>
            )}

            {hasContent && (
              <div className="live-ui-editor-field" data-wide="true">
                <div className="live-ui-editor-content-head">
                  <span className="live-ui-field-label">Content</span>
                  <Segmented<"text" | "html">
                    aria-label="Content"
                    value={draft.contentMode}
                    options={[
                      { value: "text", label: draft.kind === "banner" ? "Text" : "Structured" },
                      { value: "html", label: "HTML" },
                    ]}
                    onChange={(contentMode) => set({ contentMode })}
                  />
                </div>
                {draft.contentMode === "html" ? (
                  <>
                    <TextArea
                      aria-label="HTML"
                      className="live-ui-textarea live-ui-code"
                      onChange={(event) => set({ html: event.target.value })}
                      placeholder={'<div class="stack">…</div>\n<script>window.klein.setState({ … })</script>'}
                      rows={9}
                      spellCheck={false}
                      value={draft.html}
                    />
                    <small className="live-ui-field-hint">
                      Runs sandboxed with Klein's colours. window.klein offers state, setState, runAction, sendPrompt, notify and close.
                    </small>
                  </>
                ) : draft.kind === "banner" ? null : (
                  <>
                    <TextArea
                      aria-label="Body"
                      className="live-ui-textarea"
                      onChange={(event) => set({ body: event.target.value })}
                      placeholder="What it says."
                      rows={3}
                      value={draft.body}
                    />
                    <details className="live-ui-editor-more" open={draft.extra !== ""}>
                      <summary>{draft.kind === "modal" ? "Fields and buttons (JSON)" : "Stats, items and buttons (JSON)"}</summary>
                      <TextArea
                        aria-label="JSON"
                        className="live-ui-textarea live-ui-code"
                        onChange={(event) => set({ extra: event.target.value })}
                        placeholder={
                          draft.kind === "modal"
                            ? '{ "fields": [{ "id": "topic", "label": "Topic", "type": "text" }],\n  "buttons": [{ "label": "Ask", "variant": "primary", "action": { "type": "send-prompt", "prompt": "Explain {{topic}}" } }] }'
                            : '{ "stats": [{ "label": "Open", "value": "3" }] }'
                        }
                        rows={6}
                        spellCheck={false}
                        value={draft.extra}
                      />
                    </details>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        {error !== null && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={saving || draft.id.trim() === "" || taken} type="submit">
            {editing ? "Save" : "Add"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
