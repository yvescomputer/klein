// Klein Live UI in the window: the custom stylesheet, and the buttons,
// banners, widgets and dialogs an agent (or the user, in Settings) added to
// Klein's chrome. Everything here draws from one LiveUiState pushed by main
// (main/live-ui.ts) and hands what the user clicks to one action runner in
// app.tsx; a paused ("safe mode") state draws none of it.

import { createContext, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { ChevronDown, PauseCircle, X } from "./icons/index.js";
import { Button, ColorField, IconButton, ItemButton, Slider, TextArea, TextField, Toggle } from "./controls.js";
import { Dialog } from "./dialog.js";
import {
  EMPTY_LIVE_UI_STATE,
  compileLiveCss,
  interpolateAction,
  uiContentHash,
  type LiveUiApi,
  type LiveUiState,
  type UiAction,
  type UiBannerSlot,
  type UiBannerSurface,
  type UiButtonSlot,
  type UiButtonSurface,
  type UiCommandSurface,
  type UiFloatingPosition,
  type UiInlineAction,
  type UiModalField,
  type UiModalSurface,
  type UiSurface,
  type UiWidgetSlot,
  type UiWidgetSurface,
} from "../shared/live-ui.js";
import { LiveUiIcon } from "./live-ui-icons.js";
import { LIVE_UI_STYLE_ID, liveUiShieldHeld, setLiveUiRestyle } from "./live-ui-shield.js";
import { LiveUiFrame, type LiveUiToken, type UiActionOrigin, type UiActionRunner } from "./live-ui-frame.js";
import { Select } from "./select.js";
import type { PaletteAction } from "./palette.js";
import { keysFor } from "./shortcuts.js";

export { LIVE_UI_STYLE_ID };

/** window.klein.ui, when there is one (a test's partial window.klein has none). */
export function liveUiApi(): LiveUiApi | undefined {
  return (window as { klein?: { ui?: LiveUiApi } }).klein?.ui;
}

/** Calls into main whose failure has nowhere better to go than the console. */
export function quietly(promise: Promise<unknown> | undefined): void {
  void promise?.catch(() => console.warn("klein: live UI request failed."));
}

/** What the surfaces sit in: the chat and project on screen, for frames that want to know. */
export interface LiveUiFrameContext {
  projectName?: string;
  chatTitle?: string;
}

/** Shared with components deep in the tree (the composer) without threading props through memoized panes. */
export interface LiveUiRuntime {
  state: LiveUiState;
  onAction: UiActionRunner;
  context: LiveUiFrameContext;
}

export const LiveUiContext = createContext<LiveUiRuntime | null>(null);

// ---- state helpers -----------------------------------------------------------------------------

/** Where a custom control's action comes from: named as the user sees it in Settings. */
export function originOf(surface: UiSurface): UiActionOrigin {
  return { surfaceId: surface.id, title: surface.name };
}

/**
 * The state the window draws while Klein asks the user something (shielded):
 * as if paused, with no custom dialog open. Main's own state is untouched.
 */
export function shieldLiveUi(state: LiveUiState, shielded: boolean): LiveUiState {
  return shielded ? { ...state, suspended: true, openModalId: null } : state;
}

export { useLiveUiShield, useLiveUiShieldCount } from "./live-ui-shield.js";

/**
 * Runs a sequence's steps in order. Before each, the Live UI token must still
 * be the one it started with: paused or shielded since, even briefly, the rest
 * doesn't run.
 */
export async function runSteps(
  steps: readonly UiAction[],
  run: (step: UiAction) => Promise<void>,
  token: LiveUiToken,
): Promise<void> {
  const start = token();
  for (const step of steps) {
    if (start === null || token() !== start) return;
    await run(step);
  }
}

/** Whether a state from main is older than the one shown (an IPC reply that crossed a broadcast). */
export function staleLiveUi(current: LiveUiState, next: LiveUiState): boolean {
  return next.revision < current.revision;
}

function byOrder(a: UiSurface, b: UiSurface): number {
  return a.order - b.order || a.createdAt - b.createdAt;
}

/** The enabled surfaces of a kind, in order; none while paused. */
export function liveSurfaces<K extends UiSurface["kind"]>(state: LiveUiState, kind: K): Extract<UiSurface, { kind: K }>[] {
  if (state.suspended) return [];
  return state.surfaces
    .filter((surface): surface is Extract<UiSurface, { kind: K }> => surface.kind === kind && surface.enabled)
    .sort(byOrder);
}

export function slotButtons(state: LiveUiState, slot: UiButtonSlot): UiButtonSurface[] {
  return liveSurfaces(state, "button").filter((button) => button.slot === slot);
}

export function slotWidgets(state: LiveUiState, slot: UiWidgetSlot): UiWidgetSurface[] {
  return liveSurfaces(state, "widget").filter((widget) => widget.slot === slot);
}

export function slotBanners(state: LiveUiState, slot: UiBannerSlot): UiBannerSurface[] {
  return liveSurfaces(state, "banner").filter((banner) => banner.slot === slot);
}

/** The custom dialog on screen, if any. */
export function openLiveModal(state: LiveUiState): UiModalSurface | undefined {
  if (state.suspended || state.openModalId === null) return undefined;
  return state.surfaces.find(
    (surface): surface is UiModalSurface => surface.kind === "modal" && surface.id === state.openModalId && surface.enabled,
  );
}

/** A button's pressed look: its style is on, or the surface it stands for is on (a dialog: open). */
export function buttonActive(button: UiButtonSurface, state: LiveUiState): boolean {
  if (button.activeWhenStyleId !== undefined) {
    const style = state.surfaces.find((surface) => surface.id === button.activeWhenStyleId);
    if (style?.kind === "style" && style.enabled) return true;
  }
  if (button.activeWhenSurfaceId !== undefined) {
    const target = state.surfaces.find((surface) => surface.id === button.activeWhenSurfaceId);
    if (target !== undefined) {
      if (target.kind === "modal") return state.openModalId === target.id;
      if (target.enabled) return true;
    }
  }
  return false;
}

// ---- live CSS ----------------------------------------------------------------------------------

/**
 * Keeps <style id="klein-custom-css"> last in <head>, holding every enabled
 * style surface; empty the moment Live UI is paused, gone on unmount.
 */
export function useLiveUiStyle(state: LiveUiState): void {
  const css = useMemo(() => (state.suspended ? "" : compileLiveCss(state)), [state]);
  const latest = useRef(css);
  latest.current = css;
  useLayoutEffect(() => writeLiveCss(css), [css]);
  // When the last question (a dialog, a permission picker) goes, the shield puts this back.
  useLayoutEffect(() => setLiveUiRestyle(() => writeLiveCss(latest.current)), []);
  useEffect(
    () => () => {
      document.getElementById(LIVE_UI_STYLE_ID)?.remove();
    },
    [],
  );
}

function writeLiveCss(css: string): void {
  let style = document.getElementById(LIVE_UI_STYLE_ID);
  if (!(style instanceof HTMLStyleElement)) {
    style?.remove();
    style = document.createElement("style");
    style.id = LIVE_UI_STYLE_ID;
  }
  // Last in <head>, so it wins over Klein's own sheets at equal specificity.
  if (style.parentNode !== document.head || style.nextElementSibling !== null) document.head.append(style);
  // While Klein is asking something, none at all, whatever was computed.
  const text = liveUiShieldHeld() ? "" : css;
  if (style.textContent !== text) style.textContent = text;
}

// ---- buttons -----------------------------------------------------------------------------------

/** Each slot borrows the classes of the native controls around it, so a custom button reads as Klein's own. */
const SLOT_CLASS: Record<UiButtonSlot, string> = {
  toolbar: "live-ui-btn",
  "sidebar-nav": "side-nav-row live-ui-nav-row",
  composer: "mode-trigger live-ui-composer-btn",
  floating: "live-ui-btn live-ui-floating-btn",
};

export const LiveUiButtons = memo(function LiveUiButtons({
  slot,
  state,
  onAction,
}: {
  slot: UiButtonSlot;
  state: LiveUiState;
  onAction: UiActionRunner;
}) {
  const buttons = slotButtons(state, slot);
  if (buttons.length === 0) return null;
  return (
    <>
      {buttons.map((button) => {
        const active = buttonActive(button, state);
        const iconOnly = button.iconOnly === true && button.icon !== undefined;
        const tip = button.tooltip ?? button.label;
        const props = {
          "aria-label": iconOnly ? button.label : undefined,
          "aria-pressed": button.activeWhenStyleId !== undefined || button.activeWhenSurfaceId !== undefined ? active : undefined,
          className: `${SLOT_CLASS[slot]}${slot === "composer" && iconOnly ? " mode-trigger-icon-only" : ""}`,
          "data-active": active || undefined,
          "data-icon-only": iconOnly || undefined,
          "data-live-ui": button.id,
          "data-slot": slot,
          "data-variant": button.variant ?? "default",
          onClick: () => onAction(button.action, originOf(button)),
          title: tip,
        };
        const content = (
          <>
            <LiveUiIcon icon={button.icon} size={slot === "sidebar-nav" ? 16 : 15} />
            {!iconOnly && <span className="live-ui-btn-label">{button.label}</span>}
            {button.badge !== undefined && <span className="live-ui-badge">{button.badge}</span>}
          </>
        );
        if (slot === "sidebar-nav" || slot === "composer") {
          return <ItemButton {...props} key={button.id} kind={slot === "sidebar-nav" ? "row" : "trigger"}>{content}</ItemButton>;
        }
        const variant = button.variant === "primary" ? "primary" : slot === "floating" ? "secondary" : "ghost";
        return <Button {...props} key={button.id} size={slot === "floating" ? "md" : "sm"} variant={variant}>{content}</Button>;
      })}
    </>
  );
});

/** The composer's custom buttons, read from LiveUiContext so memoized chat panes needn't pass them down. */
export const LiveUiComposerButtons = memo(function LiveUiComposerButtons() {
  const runtime = useContext(LiveUiContext);
  if (runtime === null) return null;
  return <LiveUiButtons slot="composer" state={runtime.state} onAction={runtime.onAction} />;
});

/** The toolbar pill that says custom UI is paused, and brings it back in one click. */
export const LiveUiPausedChip = memo(function LiveUiPausedChip({ state }: { state: LiveUiState }) {
  if (!state.suspended || state.surfaces.length === 0) return null;
  return (
    <ItemButton
      kind="trigger"
      className="live-ui-paused-chip"
      onClick={() => quietly(liveUiApi()?.setSuspended(false))}
      title={`Custom UI is paused. Resume it  ${keysFor("toggle-live-ui")}`}
    >
      <PauseCircle size={12} />
      <span>Custom UI paused</span>
      <span className="live-ui-paused-resume">Resume</span>
    </ItemButton>
  );
});

// ---- inline actions (banners, widgets) ---------------------------------------------------------

function InlineActions({
  actions,
  origin,
  onAction,
}: {
  /** The banner or widget they belong to. */
  origin: UiActionOrigin;
  actions: readonly UiInlineAction[] | undefined;
  onAction: UiActionRunner;
}) {
  if (actions === undefined || actions.length === 0) return null;
  return (
    <div className="live-ui-actions">
      {actions.map((entry) => (
        <Button
          size="sm"
          variant={entry.variant && entry.variant !== "default" ? entry.variant : "secondary"}
          data-variant={entry.variant ?? "default"}
          key={entry.id}
          onClick={() => onAction(entry.action, origin)}
        >
          {entry.label}
        </Button>
      ))}
    </div>
  );
}

// ---- banners -----------------------------------------------------------------------------------

export const LiveUiBanners = memo(function LiveUiBanners({
  slot,
  state,
  onAction,
  context,
}: {
  slot: UiBannerSlot;
  state: LiveUiState;
  onAction: UiActionRunner;
  context?: LiveUiFrameContext;
}) {
  const banners = slotBanners(state, slot);
  if (banners.length === 0) return null;
  return (
    <div className="live-ui-banners" data-slot={slot}>
      {banners.map((banner) => (
        <div
          className="live-ui-banner"
          data-html={banner.html !== undefined ? "true" : undefined}
          data-live-ui={banner.id}
          data-tone={banner.tone ?? "neutral"}
          key={banner.id}
          role="status"
        >
          {banner.html !== undefined ? (
            <div className="live-ui-banner-frame">
              <LiveUiFrame
                {...(context !== undefined ? { context } : {})}
                // A replacement banner under the same id (and HTML) is a new frame, with its own state.
                key={`${banner.id}:${banner.createdAt}`}
                instance={banner.createdAt}
                initialHeight={banner.height ?? 36}
                maxHeight={160}
                revision={uiContentHash(banner.html)}
                slot={slot}
                surfaceId={banner.id}
                title={banner.text}
                onAction={onAction}
                onClose={() => quietly(liveUiApi()?.toggle(banner.id, false))}
              />
            </div>
          ) : (
            <>
              {banner.icon !== undefined && (
                <span className="live-ui-banner-icon">
                  <LiveUiIcon icon={banner.icon} size={14} />
                </span>
              )}
              <span className="live-ui-banner-text">
                <span className="live-ui-banner-title">{banner.text}</span>
                {banner.subtext !== undefined && <span className="live-ui-banner-sub">{banner.subtext}</span>}
              </span>
              <InlineActions actions={banner.actions} origin={originOf(banner)} onAction={onAction} />
            </>
          )}
          {banner.dismissible === true && (
            <IconButton
              size="xs"
              aria-label={`Dismiss ${banner.name}`}
              onClick={() => quietly(liveUiApi()?.toggle(banner.id, false))}
              title="Dismiss"
            >
              <X size={14} />
            </IconButton>
          )}
        </div>
      ))}
    </div>
  );
});

// ---- widgets -----------------------------------------------------------------------------------

function WidgetContent({
  widget,
  onAction,
  context,
}: {
  widget: UiWidgetSurface;
  onAction: UiActionRunner;
  context: LiveUiFrameContext | undefined;
}) {
  const content = widget.content;
  if (content.kind === "html") {
    return (
      <LiveUiFrame
        {...(context !== undefined ? { context } : {})}
        {...(widget.height !== undefined ? { initialHeight: widget.height } : {})}
        // A replacement widget under the same id (and HTML) is a new frame, with its own state.
        key={`${widget.id}:${widget.createdAt}`}
        instance={widget.createdAt}
        maxHeight={widget.slot === "side-panel" ? 1400 : Math.max(widget.height ?? 0, 520)}
        // Keyed by the HTML alone: collapsing or moving the widget never reloads it.
        revision={uiContentHash(content.html)}
        slot={widget.slot}
        surfaceId={widget.id}
        title={widget.title}
        onAction={onAction}
        onClose={() => quietly(liveUiApi()?.toggle(widget.id, false))}
      />
    );
  }
  return (
    <div className="live-ui-widget-structured">
      {content.body !== undefined && <p className="live-ui-widget-text">{content.body}</p>}
      {content.stats !== undefined && content.stats.length > 0 && (
        <div className="live-ui-stats">
          {content.stats.map((stat, index) => (
            <div className="live-ui-stat" data-tone={stat.tone ?? "neutral"} key={`${stat.label}-${index}`}>
              <span className="live-ui-stat-value">{stat.value}</span>
              <span className="live-ui-stat-label">{stat.label}</span>
            </div>
          ))}
        </div>
      )}
      {content.items !== undefined && content.items.length > 0 && (
        <ul className="live-ui-items">
          {content.items.map((item) => {
            const inner = (
              <>
                <span className="live-ui-item-text">
                  <span className="live-ui-item-label">{item.label}</span>
                  {item.detail !== undefined && <span className="live-ui-item-detail">{item.detail}</span>}
                </span>
                {item.badge !== undefined && <span className="live-ui-badge">{item.badge}</span>}
              </>
            );
            const action = item.action;
            return (
              <li key={item.id}>
                {action !== undefined ? (
                  <ItemButton kind="row" className="live-ui-item" onClick={() => onAction(action, originOf(widget))}>
                    {inner}
                  </ItemButton>
                ) : (
                  <div className="live-ui-item">{inner}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <InlineActions actions={content.buttons} origin={originOf(widget)} onAction={onAction} />
    </div>
  );
}

function WidgetCard({
  widget,
  onAction,
  context,
}: {
  widget: UiWidgetSurface;
  onAction: UiActionRunner;
  context: LiveUiFrameContext | undefined;
}) {
  const bodyId = useId();
  const collapsed = widget.collapsible === true && widget.collapsed === true;
  const floating = widget.slot === "floating";
  return (
    <section
      aria-label={widget.title}
      className="live-ui-widget"
      data-collapsed={collapsed ? "true" : undefined}
      data-live-ui={widget.id}
      data-slot={widget.slot}
      style={floating ? { width: widget.width ?? 280 } : undefined}
    >
      <header className="live-ui-widget-head">
        {widget.collapsible === true ? (
          <ItemButton
            kind="disclosure"
            aria-controls={bodyId}
            aria-expanded={!collapsed}
            className="live-ui-widget-toggle"
            onClick={() => quietly(liveUiApi()?.setCollapsed(widget.id, !collapsed))}
            title={collapsed ? "Expand" : "Collapse"}
          >
            <LiveUiIcon icon={widget.icon} size={14} />
            <span className="live-ui-widget-title">{widget.title}</span>
            <ChevronDown className="live-ui-widget-caret" size={14} />
          </ItemButton>
        ) : (
          <span className="live-ui-widget-toggle" data-static="true">
            <LiveUiIcon icon={widget.icon} size={14} />
            <span className="live-ui-widget-title">{widget.title}</span>
          </span>
        )}
        <IconButton
          size="xs"
          aria-label={`Hide ${widget.title}`}
          className="live-ui-widget-close"
          onClick={() => quietly(liveUiApi()?.toggle(widget.id, false))}
          title="Hide (turn back on in Settings › Appearance)"
        >
          <X size={12} />
        </IconButton>
      </header>
      {/* Kept mounted while collapsed, so an HTML widget keeps running and keeps what was typed. */}
      <div className="live-ui-widget-body" hidden={collapsed} id={bodyId}>
        <WidgetContent context={context} widget={widget} onAction={onAction} />
      </div>
    </section>
  );
}

const CORNERS: readonly UiFloatingPosition[] = ["top-right", "bottom-left", "bottom-right"];

export const LiveUiWidgets = memo(function LiveUiWidgets({
  slot,
  state,
  onAction,
  context,
}: {
  slot: UiWidgetSlot;
  state: LiveUiState;
  onAction: UiActionRunner;
  context?: LiveUiFrameContext;
}) {
  const widgets = slotWidgets(state, slot);
  if (widgets.length === 0) return null;
  if (slot === "floating") {
    return (
      <>
        {CORNERS.map((corner) => {
          const here = widgets.filter((widget) => (widget.position ?? "bottom-right") === corner);
          if (here.length === 0) return null;
          return (
            <div className="live-ui-corner" data-corner={corner} key={corner}>
              {here.map((widget) => (
                <WidgetCard context={context} key={widget.id} widget={widget} onAction={onAction} />
              ))}
            </div>
          );
        })}
      </>
    );
  }
  return (
    <div className="live-ui-widgets" data-slot={slot}>
      {widgets.map((widget) => (
        <WidgetCard context={context} key={widget.id} widget={widget} onAction={onAction} />
      ))}
    </div>
  );
});

/** The layer over the panes: floating widgets in their corners, floating buttons bottom-left. */
export const LiveUiFloating = memo(function LiveUiFloating({
  state,
  onAction,
  context,
}: {
  state: LiveUiState;
  onAction: UiActionRunner;
  context?: LiveUiFrameContext;
}) {
  const buttons = slotButtons(state, "floating");
  const widgets = slotWidgets(state, "floating");
  if (buttons.length === 0 && widgets.length === 0) return null;
  return (
    <div className="live-ui-floating">
      <LiveUiWidgets {...(context !== undefined ? { context } : {})} slot="floating" state={state} onAction={onAction} />
      {buttons.length > 0 && (
        <div className="live-ui-floating-buttons">
          <LiveUiButtons slot="floating" state={state} onAction={onAction} />
        </div>
      )}
    </div>
  );
});

/** Whether the side panel has a Custom tab to show. */
export function hasSidePanelWidgets(state: LiveUiState): boolean {
  return slotWidgets(state, "side-panel").length > 0;
}

// ---- modals ------------------------------------------------------------------------------------

type FieldValue = string | number | boolean;

function initialValue(field: UiModalField): FieldValue {
  const given = field.defaultValue;
  switch (field.type) {
    case "toggle":
      return given === true || given === "true";
    case "number":
    case "range": {
      const number = typeof given === "number" ? given : Number(given);
      if (Number.isFinite(number) && given !== undefined && given !== "") return number;
      return field.min ?? 0;
    }
    case "color":
      return typeof given === "string" && /^#[0-9a-f]{6}$/i.test(given) ? given.toLowerCase() : "#2762e6";
    case "select":
      return typeof given === "string" && field.options?.some((option) => option.value === given)
        ? given
        : (field.options?.[0]?.value ?? "");
    default:
      return given === undefined ? "" : String(given);
  }
}

function ModalField({
  field,
  value,
  onChange,
}: {
  field: UiModalField;
  value: FieldValue;
  onChange: (value: FieldValue) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const described = field.hint !== undefined ? { "aria-describedby": hintId } : {};
  let control: ReactNode;
  switch (field.type) {
    case "textarea":
      control = (
        <TextArea
          {...described}
          className="live-ui-textarea"
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={field.placeholder}
          rows={4}
          value={String(value)}
        />
      );
      break;
    case "select":
      control = (
        <Select<string>
          {...described}
          aria-labelledby={`${id}-label`}
          className="live-ui-select"
          options={(field.options ?? []).map((option) => ({ value: option.value, label: option.label }))}
          value={String(value)}
          onChange={(next) => onChange(next)}
        />
      );
      break;
    case "toggle":
      control = (
        <Toggle {...described} aria-labelledby={`${id}-label`} checked={value === true} id={id} onChange={onChange} />
      );
      break;
    case "number":
      control = (
        <TextField
          {...described}
          className="live-ui-number"
          id={id}
          max={field.max}
          min={field.min}
          onChange={(event) => onChange(event.target.value === "" ? "" : Number(event.target.value))}
          placeholder={field.placeholder}
          step={field.step}
          type="number"
          value={value === "" ? "" : Number(value)}
        />
      );
      break;
    case "range":
      control = (
        <span className="live-ui-range">
          <Slider
            {...described}
            id={id}
            max={field.max ?? 100}
            min={field.min ?? 0}
            onChange={onChange}
            step={field.step ?? 1}
            value={Number(value)}
          />
          <output className="live-ui-range-value" htmlFor={id}>
            {String(value)}
          </output>
        </span>
      );
      break;
    case "color":
      control = (
        <ColorField {...described} id={id} onChange={(event) => onChange(event.target.value)} value={String(value)} />
      );
      break;
    default:
      control = (
        <TextField
          {...described}
          id={id}
          onChange={(event) => onChange(event.target.value)}
          placeholder={field.placeholder}
          type="text"
          value={String(value)}
        />
      );
  }
  const inline = field.type === "toggle" || field.type === "color";
  return (
    <div className="live-ui-field" data-inline={inline ? "true" : undefined} data-type={field.type}>
      <label className="live-ui-field-label" htmlFor={field.type === "select" ? undefined : id} id={`${id}-label`}>
        {field.label}
      </label>
      {control}
      {field.hint !== undefined && (
        <small className="live-ui-field-hint" id={hintId}>
          {field.hint}
        </small>
      )}
    </div>
  );
}


function LiveUiModalDialog({
  modal,
  onAction,
  onClose,
  context,
}: {
  modal: UiModalSurface;
  onAction: UiActionRunner;
  onClose: () => void;
  context: LiveUiFrameContext | undefined;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  const content = modal.content;
  const fields = content.kind === "structured" ? (content.fields ?? []) : [];
  const [values, setValues] = useState<Record<string, FieldValue>>(() =>
    Object.fromEntries(fields.map((field) => [field.id, initialValue(field)])),
  );
  const [frameMax, setFrameMax] = useState(() => frameRoom());
  useEffect(() => {
    const onResize = () => setFrameMax(frameRoom());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const press = (button: { action?: UiAction; close?: boolean }) => {
    // Closed first, so an action that opens another dialog isn't closed with this one.
    if (button.close !== false) onClose();
    if (button.action !== undefined) onAction(interpolateAction(button.action, values), originOf(modal));
  };
  const buttons = content.kind === "structured" ? (content.buttons ?? []) : [];
  const submitWith = buttons.find((button) => button.variant === "primary")
    ?? (buttons.length === 1 && buttons[0]?.variant !== "danger" ? buttons[0] : undefined);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (submitWith !== undefined) press(submitWith);
  };

  return (
    <Dialog
      aria-describedby={modal.subtitle !== undefined ? subtitleId : undefined}
      aria-labelledby={titleId}
      data-live-ui={modal.id}
      data-size={modal.size ?? "medium"}
      overlayClassName="live-ui-overlay"
      className="live-ui-modal"
      onClose={onClose}
    >
      <header className="live-ui-modal-head">
        {modal.icon !== undefined && (
          <span className="live-ui-modal-icon">
            <LiveUiIcon icon={modal.icon} size={16} />
          </span>
        )}
        <div className="live-ui-modal-titles">
          <h2 className="live-ui-modal-title" id={titleId}>
            {modal.title}
          </h2>
          {modal.subtitle !== undefined && (
            <p className="live-ui-modal-subtitle" id={subtitleId}>
              {modal.subtitle}
            </p>
          )}
        </div>
        <IconButton
          aria-label="Close"
          className="live-ui-modal-close"
          onClick={onClose}
          ref={closeRef}
          title="Close"
        >
          <X size={16} />
        </IconButton>
      </header>
      {content.kind === "html" ? (
        <div className="live-ui-modal-frame">
          <LiveUiFrame
            {...(context !== undefined ? { context } : {})}
            key={`${modal.id}:${modal.createdAt}`}
            instance={modal.createdAt}
            initialHeight={content.height ?? 240}
            maxHeight={frameMax}
            revision={uiContentHash(content.html)}
            slot="modal"
            surfaceId={modal.id}
            title={modal.title}
            onAction={onAction}
            onClose={onClose}
            // Tab off either end of the frame's content comes back to the dialog's own controls.
            onFocusEdge={() => closeRef.current?.focus()}
          />
        </div>
      ) : (
        <form className="live-ui-modal-form" onSubmit={onSubmit}>
          <div className="live-ui-modal-body">
            {content.body !== undefined && <p className="live-ui-modal-text">{content.body}</p>}
            {fields.map((field) => (
              <ModalField
                field={field}
                key={field.id}
                value={values[field.id] ?? initialValue(field)}
                onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
              />
            ))}
          </div>
          <div className="dialog-actions live-ui-modal-actions">
            {buttons.length === 0 ? (
              <Button variant="primary" autoFocus={fields.length === 0} onClick={onClose}>
                Done
              </Button>
            ) : (
              buttons.map((button) => (
                <Button
                  key={button.id}
                  type={button === submitWith ? "submit" : "button"}
                  variant={button.variant === "primary" || button.variant === "danger" ? button.variant : "secondary"}
                  onClick={button === submitWith ? undefined : () => press(button)}
                >
                  {button.label}
                </Button>
              ))
            )}
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** How tall a dialog's frame may grow: 760px, or what the window leaves under the title. */
function frameRoom(): number {
  return Math.max(160, Math.min(760, Math.round(window.innerHeight * 0.76) - 96));
}

export const LiveUiModal = memo(function LiveUiModal({
  state,
  onAction,
  context,
}: {
  state: LiveUiState;
  onAction: UiActionRunner;
  context?: LiveUiFrameContext;
}) {
  const modal = openLiveModal(state);
  if (modal === undefined) return null;
  return (
    <LiveUiModalDialog
      context={context}
      // Changed content starts its form (or frame) again; a new title or size doesn't.
      key={`${modal.id}:${modal.createdAt}:${uiContentHash(JSON.stringify(modal.content))}`}
      modal={modal}
      onAction={onAction}
      onClose={() => quietly(liveUiApi()?.closeModal())}
    />
  );
});

// ---- palette -----------------------------------------------------------------------------------

/** The Command Palette's Live UI rows: custom commands, custom dialogs, and managing it all. */
export function liveUiPaletteActions(
  state: LiveUiState,
  {
    onAction,
    onManage,
    shielded = false,
  }: {
    onAction: UiActionRunner;
    onManage: () => void;
    /** Klein is asking the user something: custom commands and dialogs wait; managing custom UI doesn't. */
    shielded?: boolean;
  },
): PaletteAction[] {
  const actions: PaletteAction[] = [];
  const custom = shielded ? EMPTY_LIVE_UI_STATE : state;
  for (const command of liveSurfaces(custom, "command") as UiCommandSurface[]) {
    actions.push({
      id: `ui-command-${command.id}`,
      group: "Custom",
      label: command.label,
      ...(command.hint !== undefined ? { hint: command.hint } : {}),
      keywords: [command.keywords, command.name, "custom"].filter(Boolean).join(" "),
      run: () => onAction(command.action, originOf(command)),
    });
  }
  for (const modal of liveSurfaces(custom, "modal")) {
    actions.push({
      id: `ui-modal-${modal.id}`,
      group: "Custom",
      label: `Open ${modal.title}`,
      ...(modal.subtitle !== undefined ? { hint: modal.subtitle } : {}),
      keywords: `${modal.name} custom dialog`,
      run: () => onAction({ type: "open-modal", modalId: modal.id }),
    });
  }
  if (state.surfaces.length > 0) {
    actions.push({
      id: "ui-suspend",
      group: "Commands",
      label: state.suspended ? "Resume custom UI" : "Pause custom UI",
      hint: keysFor("toggle-live-ui"),
      keywords: "live ui safe mode custom css buttons widgets",
      run: () => quietly(liveUiApi()?.setSuspended(!state.suspended)),
    });
  }
  if (state.undoCount > 0) {
    actions.push({
      id: "ui-undo",
      group: "Commands",
      label: "Undo last custom UI change",
      keywords: "live ui revert",
      run: () => quietly(liveUiApi()?.undo()),
    });
  }
  actions.push({
    id: "ui-manage",
    group: "Commands",
    label: "Manage custom UI…",
    keywords: "live ui custom css buttons widgets banners appearance",
    run: onManage,
  });
  return actions;
}
