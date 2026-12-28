// The window: one ground, a list on the left, a column in the middle. No part
// of it draws a panel around another part.

import { cloneElement, isValidElement, useState, type CSSProperties, type ReactElement } from "react";
import { CircleAlert, PanelLeft, PanelRight, RefreshCw, SquarePen, X } from "../icons/index.js";
import { Button, IconButton, ItemButton } from "../controls.js";
import { useWindowWidth } from "../hooks.js";
import type { PaneResizer } from "../pane-resizer.js";
import { keysFor } from "../shortcuts.js";
import { UpdateNews } from "../update-status.js";
import { ASIDE_FROM, AsideHost, useContextCard } from "./aside-host.js";
import type { ShellProps, ToolbarProps } from "./layout-props.js";
import { Sidebar } from "./list/sidebar.js";
import { StartLine } from "./start-line.js";

/**
 * How much wider the list is drawn than the width Klein saves, which was picked
 * for shorter rows (see --list-more).
 */
const LIST_MORE = 32;

/** The drag handle works in the width on screen. */
function listResizer(resizer: ShellProps["sidebarResizer"]) {
  if (!isValidElement(resizer)) return resizer;
  const handle = resizer as ReactElement<Parameters<typeof PaneResizer>[0]>;
  const { width, min, max, stored, onResize } = handle.props;
  return cloneElement(handle, {
    width: width + LIST_MORE, min: min + LIST_MORE, max: max + LIST_MORE,
    stored: stored === undefined ? undefined : stored + LIST_MORE,
    onResize: (next: number) => onResize(next - LIST_MORE),
  });
}

/**
 * For the elements around everything a chat draws in. React 18 keeps an
 * element's last props on its DOM node, children included, and renews them only
 * when an attribute or listener of its own changes. These hardly ever change,
 * so they would hold on to chats closed long ago: a listener that is new with
 * each render keeps their props current.
 */
const renewed = () => ({ onTouchCancel: () => undefined });

export function Shell({
  settled, paneWidths, chatsShown, sidebarOverlay, onToggleSidebar, sidebar, sidebarResizer, toolbar, activeTab, activeDraft, panes,
  backdrop, access, bannersTop, bannersBottom, floating, sidePanel, panelState, overlays,
}: ShellProps) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const roomy = useWindowWidth() >= ASIDE_FROM;
  const alone = panelState === undefined;
  const context = useContextCard(host, activeTab?.id, roomy && alone && activeTab !== undefined && !activeDraft, alone);
  return (
    <AsideHost.Provider value={context}>
      <div
        className="app"
        data-booted={settled ? "true" : undefined}
        data-chats={chatsShown ? "shown" : "hidden"}
        data-sidebar-overlay={sidebarOverlay || undefined}
        data-panel={panelState}
        data-wallpaper={backdrop.shown ? "" : undefined}
        data-aside={context.docked ? "true" : undefined}
        style={paneWidths as CSSProperties}
        {...renewed()}
      >
        <StartLine shown={activeDraft && !backdrop.shown} />
        <Button variant="primary" className="skip-workspace" onClick={() => document.getElementById("workspace")?.focus()}>
          Skip to workspace
        </Button>
        {sidebarOverlay && <div aria-hidden className="list-scrim" onClick={onToggleSidebar} />}
        <Sidebar {...sidebar} onDismissOverlay={sidebarOverlay ? onToggleSidebar : undefined} />
        {listResizer(sidebarResizer)}
        <Toolbar {...toolbar} />
        <div className="live-ui-stage" {...renewed()}>
          {access}
          {bannersTop}
          <main
            aria-label={activeDraft || !activeTab ? "New chat" : activeTab.title}
            className="panes"
            id="workspace"
            tabIndex={-1}
            data-backdrop={backdrop.shown ? "true" : "false"}
            data-backdrop-blur={backdrop.blur}
            {...renewed()}
          >
            {backdrop.node}
            {panes}
            {floating}
            {/* The chat's context (aside-host.ts); its parts draw into it, seen or not. */}
            <aside
              aria-label="Chat context"
              className="aside"
              data-place={context.docked ? "margin" : "over"}
              data-shown={context.shown ? "true" : "false"}
              hidden={activeTab === undefined}
              {...(!context.shown ? { inert: "" } : {})}
            >
              <div className="aside-parts" ref={setHost} />
            </aside>
          </main>
          {bannersBottom}
        </div>
        {sidePanel}
        {overlays}
        {/* Last so window drag regions cannot swallow the toggle's clicks. */}
        <IconButton
          aria-label="Sidebar"
          aria-controls="chats-sidebar"
          aria-expanded={chatsShown}
          className="sidebar-toggle"
          onClick={onToggleSidebar}
          title={`${chatsShown ? "Hide" : "Show"} sidebar  ${keysFor("toggle-history")}`}
        >
          <PanelLeft size={16} />
        </IconButton>
      </div>
    </AsideHost.Provider>
  );
}

/** Project, then title: the grey says which is which. */
export function Toolbar({
  chatsShown, onNewChat, workspaceSwitcher, project, projectTitle, tab, draft, remote, storeError, launchError,
  onDismissLaunchError, update, onInstallUpdate, onShowUpdates, liveUi, details, panel,
}: ToolbarProps) {
  return (
    <div className="toolbar" role="group" aria-label="Workspace actions">
      <div className="bar-lead">
        {!chatsShown && (
          <IconButton aria-label="New chat" onClick={onNewChat} title={`New chat  ${keysFor("new-tab")}`}><SquarePen size={16} /></IconButton>
        )}
      </div>
      <div className="bar-title" title={projectTitle}>
        {/* A new chat's page says its project itself. */}
        <span className="bar-project">{project?.name ?? "No project"}</span>
        {tab !== undefined && (
          <span className="bar-chat" title={draft ? undefined : tab.title}>{draft ? "New chat" : tab.title}</span>
        )}
        {remote !== undefined && (
          <span className="bar-remote" data-status={remote.status} data-error={remote.error !== undefined ? "" : undefined} title={remote.url}>
            {remote.status !== "open" && remote.status !== "connected" && (
              <span className="conn-dot" data-error={remote.error !== undefined ? "" : undefined} data-status={remote.status} />
            )}
            {remote.label}
          </span>
        )}
      </div>
      <div className="bar-news">
        {storeError !== null && (
          <span
            className="bar-note"
            data-tone="warning"
            role="status"
            tabIndex={0}
            aria-label={`Not saving: ${storeError}. Anything changed now is lost when Klein quits.`}
            title={`Klein isn't saving changes: ${storeError}. Anything changed now is lost when it quits.`}
          >
            <CircleAlert aria-hidden="true" size={14} />
            <span>Not saving</span>
          </span>
        )}
        {/* Always mounted, so the live region exists before a message lands in it. */}
        <div className="bar-alert" role="alert">
          {launchError !== null && (
            <ItemButton
              kind="trigger"
              aria-label={`Dismiss: ${launchError.text}`}
              className="bar-note"
              data-tone={launchError.tone ?? "error"}
              onClick={onDismissLaunchError}
              title={launchError.text}
            >
              <span>{launchError.text}</span>
              <X size={12} />
            </ItemButton>
          )}
        </div>
        {update === null ? <UpdateNews onShow={onShowUpdates} /> : (
          <Button size="sm" variant="ghost" className="bar-update" aria-label="Restart to update" onClick={onInstallUpdate} title={`Klein ${update.version} is downloaded. Restart to install it.`}>
            <RefreshCw aria-hidden="true" size={14} />
            <span>Restart to update</span>
          </Button>
        )}
      </div>
      <div className="bar-tools" {...renewed()}>
        {workspaceSwitcher}
        {liveUi}
        {details}
        {panel !== null && (
          <IconButton
            aria-label={panel.open ? "Hide side panel" : "Show side panel"}
            aria-pressed={panel.open}
            className="panel-toggle"
            data-running={panel.running ? "true" : undefined}
            data-on={panel.open ? "true" : "false"}
            onClick={panel.onToggle}
            title={`${panel.open ? "Hide side panel" : "Side panel"}${panel.running ? ", command running" : ""}`}
          >
            <PanelRight size={16} />
          </IconButton>
        )}
      </div>
    </div>
  );
}
