// One picture per action, wherever it is offered: a row's menu, a project's
// menu, search. Matched on the words people see, so a new item that reuses a
// verb gets its icon without asking.

import type { ReactNode } from "react";
import { editorIcon } from "./editor-icons.js";
import {
  AppWindow, Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpToLine, Bell, BookOpen, Check, CircleCheck, CircleHelp, Clock3,
  CircleStop, CodeXml, Copy, Download, ExternalLink, FileText, Folder, FolderCog, FolderOpen, FolderPlus, Gauge,
  GitCompare, GitFork, Globe, Image, LayoutTemplate, Layers, ListChecks, MessageCircleQuestion, MessageSquare, MessagesSquare,
  Minimize2, Maximize2, Monitor, MonitorSmartphone, Network, Palette, PanelLeft, Pencil, Pin, PinOff, Plug, RefreshCw, RotateCcw,
  Search, Settings, ShieldCheck, Shuffle, Smartphone, SquarePen, Terminal, Trash2, Undo2, Workflow, X, type KleinIcon,
} from "./icons/index.js";

const ACTIONS: readonly (readonly [RegExp, KleinIcon])[] = [
  [/^new chat/i, SquarePen],
  [/^new workflow/i, Workflow],
  [/^(new group|new folder)/i, FolderPlus],
  [/^(delete|remove|clean up)/i, Trash2],
  [/^unpin/i, PinOff],
  [/^pin/i, Pin],
  [/^(rename|edit)/i, Pencil],
  [/^archive/i, Archive],
  [/^settle/i, CircleCheck],
  [/^snooze/i, Clock3],
  [/^(reopen|wake)/i, Undo2],
  [/^stop/i, CircleStop],
  [/^(close|quit|revoke)/i, X],
  [/^tell me/i, Bell],
  [/^(move or fork|show transfer)/i, MonitorSmartphone],
  [/^fork/i, GitFork],
  [/^(move to top level|bring to front)/i, ArrowUpToLine],
  [/^move up/i, ArrowUp],
  [/^move down/i, ArrowDown],
  [/^move tab left/i, ArrowLeft],
  [/^move tab right/i, ArrowRight],
  [/^expand/i, Maximize2],
  [/^collapse/i, Minimize2],
  [/^regroup/i, Shuffle],
  [/^(stack|unstack)/i, Layers],
  [/^keep open/i, Pin],
  [/^(project settings|project sharing)/i, FolderCog],
  [/^import/i, Download],
  [/^(changes|review)/i, GitCompare],
  [/^checklist/i, ListChecks],
  [/^(run|open terminal)/i, Terminal],
  [/^(open in your browser|browser)/i, Globe],
  [/^open in /i, CodeXml],
  [/^open with/i, ExternalLink],
  [/^(open folder|show in|files|browse)/i, FolderOpen],
  [/^no project/i, MessageSquare],
  [/^open chat/i, MessagesSquare],
  [/^open the audit log/i, FileText],
  [/^(copy|duplicate)/i, Copy],
  [/^find/i, Search],
  [/^(always allow|allow)/i, ShieldCheck],
  [/^(check for updates|checking for updates|retry update|view update|downloading update|update|reload|restart|reconnect)/i, RefreshCw],
  [/^(manage connections|machine details)/i, Network],
  [/^(switch to|this computer|computer)/i, Monitor],
  [/^(connect mobile|mobile access)/i, Smartphone],
  [/^(show|hide) sidebar/i, PanelLeft],
  [/^interface/i, LayoutTemplate],
  [/^settings/i, Settings],
  [/^help/i, CircleHelp],
  [/^usage/i, Gauge],
  [/^klein mcp/i, Plug],
  [/^change background/i, Image],
  [/^save preset/i, Palette],
  [/^install the cli/i, Terminal],
  [/^show welcome/i, BookOpen],
  [/^ask a side question/i, MessageCircleQuestion],
  [/^go to next/i, ArrowRight],
  [/^document/i, FileText],
  [/^open$/i, AppWindow],
  [/^show it on/i, AppWindow],
];

/** One of Klein's icons, or the logo of the editor an action opens. */
export type ActionIcon = (props: { className?: string; size?: number }) => ReactNode;

/** The picture for an action, from its label; undefined when it is a choice rather than an action. */
export function actionIcon(label: string): ActionIcon | undefined {
  const app = /^open in (.+)$/i.exec(label)?.[1];
  return (app !== undefined ? editorIcon(app) : undefined) ?? ACTIONS.find(([words]) => words.test(label))?.[1];
}

const GROUPS: Record<string, KleinIcon> = {
  Computers: Monitor,
  Presets: Palette,
  Projects: Folder,
  Settings,
  "Recently closed": RotateCcw,
  "Workflow runs": Workflow,
};

/** Search mixes chats with commands, so each row says which it is. */
export function searchIcon(group: string, label: string): ActionIcon {
  if (group === "Commands") return actionIcon(label) ?? Check;
  return GROUPS[group] ?? MessageSquare;
}
