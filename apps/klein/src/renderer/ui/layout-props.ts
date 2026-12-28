// What the app hands the window's parts. It computes the pieces (with their
// state, handlers and refs) and the parts only decide where they go.

import type { KeyboardEvent, ReactNode, Ref, RefObject } from "react";
import type { Project } from "../../shared/ipc.js";
import type { Tab } from "../state.js";
import type { SidebarProps } from "./list/sidebar.js";

export interface ToolbarProps {
  chatsShown: boolean;
  onNewChat: () => void;
  /** Where work runs; null while there is only this computer. */
  workspaceSwitcher: ReactNode;
  project: Project | undefined;
  /** The folder's path or the server's address. */
  projectTitle: string | undefined;
  tab: Tab | undefined;
  /** The active tab is a new chat's page. */
  draft: boolean;
  /** The server this chat runs on, when it isn't this computer. */
  remote: { label: string; url?: string; status: string; error?: string } | undefined;
  /** Why Klein can't save; must always be visible. */
  storeError: string | null;
  /** A passing message (an error, news, or something done) that a press dismisses. Keep its role="alert" wrapper mounted. */
  launchError: { text: string; tone?: "warning" | "info" | "done" } | null;
  onDismissLaunchError: () => void;
  /** A downloaded update, waiting for a restart. */
  update: { version: string } | null;
  onInstallUpdate: () => void;
  /** Open Settings where updates are. */
  onShowUpdates: () => void;
  /** Live UI's paused chip and its toolbar buttons. */
  liveUi: ReactNode;
  /** The chat's actions and details. */
  details: ReactNode;
  /** The side panel's toggle; null without a chat. */
  panel: { open: boolean; running: boolean; onToggle: () => void } | null;
}

export interface ShellProps {
  /** False for the first frames, while the layout settles without transitions. */
  settled: boolean;
  /** `--sidebar-width` and `--side-panel-width`, once dragged. */
  paneWidths: Record<string, string>;
  chatsShown: boolean;
  sidebarOverlay: boolean;
  onToggleSidebar: () => void;
  /** The list: chats, projects, and everything navigation can do. */
  sidebar: SidebarProps;
  sidebarResizer: ReactNode;
  toolbar: ToolbarProps;
  activeTab: Tab | undefined;
  activeDraft: boolean;
  /** Every open tab's pane, in tab order. All stay mounted (hidden chats hold drafts and scroll); only the active one is laid out. */
  panes: readonly ReactNode[];
  /** Whether the wallpaper shows, how it is blurred, and the wallpaper itself. */
  backdrop: { shown: boolean; blur: string | undefined; node: ReactNode };
  /** Access requests from a paired computer; above everything in the chat column. */
  access: ReactNode;
  /** Live UI's banners and floating widgets. */
  bannersTop: ReactNode;
  bannersBottom: ReactNode;
  floating: ReactNode;
  /** The side panel, or null when closed. `sheet` lies over the chat, `max` fills the window. */
  sidePanel: ReactNode;
  panelState: "open" | "sheet" | "max" | undefined;
  /** Settings, dialogs, the palette and context menus. Render last. */
  overlays: ReactNode;
}

export interface ChatLayoutProps {
  /** Goes on the root element, with `data-active`. */
  rootRef: RefObject<HTMLDivElement>;
  /** On screen; every other open chat stays mounted and hidden. */
  active: boolean;
  hasHistory: boolean;
  /** Screen reader progress. */
  announce: ReactNode;
  /** The scrolling conversation (`.thread` > `.thread-inner`), or its waking, failed or empty state. */
  thread: ReactNode;
  findBar: ReactNode;
  /** The side chat (/btw), when open. */
  sideChat: ReactNode;
  /** "Jump to latest" or "Needs approval" while scrolled up. */
  jump: ReactNode;
  /** The composer, or the bar that says why there is none. */
  footer: ReactNode;
}

export interface ComposerLayoutProps {
  /** On the root: its height is measured, and the drop zone found, from here. */
  rootRef: Ref<HTMLDivElement>;
  onKeyDownCapture: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** `dock` under a chat, `hero` on the new-chat page. */
  variant: "dock" | "hero";
  /** The box is too narrow for all its controls side by side. */
  compact: boolean;
  disabled: boolean;
  /** A new chat's folder and computer pickers are shown. */
  hasTray: boolean;
  /** "false", or why a dragged file is or isn't welcome. */
  dragging: string;
  dropLabel: string;
  pet: ReactNode;
  /** The / and @ menu; anchored to the editor in a dock, above everything in a hero. */
  suggestions: ReactNode;
  connection: ReactNode;
  /** Running agents and the checklist. */
  banner: ReactNode;
  queue: ReactNode;
  tray: ReactNode;
  stash: ReactNode;
  /** Attachments, chats and whole replies going out with the prompt. */
  context: ReactNode;
  /** Send, attachment, sign-in and image errors. */
  errors: ReactNode;
  editor: ReactNode;
  attach: ReactNode;
  /** The Vim mode, when on; at the end of the prompt's first line. */
  vim: ReactNode;
  liveUi: ReactNode;
  /** Agent, model, effort and fast mode. */
  model: ReactNode;
  permission: ReactNode;
  /** "Queue", while a turn runs and something is typed. */
  queueButton: ReactNode;
  /** Send, or Stop while a turn runs. */
  send: ReactNode;
}

export interface StartLayoutProps {
  active: boolean;
  starting: boolean;
  announce: ReactNode;
  composer: ReactNode;
  /** How to install or sign in to an agent, when none is usable. */
  agentHelp: ReactNode;
  /** Starting, an error, or what a worktree leaves behind. */
  status: ReactNode;
  /** Archived chats: a row that opens into a list. */
  archived: ReactNode;
}
