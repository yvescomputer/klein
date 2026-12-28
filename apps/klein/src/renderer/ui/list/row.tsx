// One chat, one line: its title, and on the right a word if it waits for the
// user, what it left behind if that wasn't read yet, a spinner while it works,
// or its age where that says something. Only a chat under Needs you has a
// second line: what it asks, or why it failed. What is on the right gives way
// to what can be done with the chat while the pointer or the keyboard is on
// the row.

import { memo } from "react";
import { Check, ChevronRight, Clock3, GitBranch, Laptop, Loader2, Monitor, Pin, Server, Workflow } from "../../icons/index.js";
import type { ProviderId } from "@klein-kit/core";
import { ATTENTION_DESCRIPTIONS, ATTENTION_LABELS, isWaiting, type Attention } from "../../attention.js";
import { IconButton, ItemButton } from "../../controls.js";
import { ListPet, listPetState } from "../../pets.js";
import { onTabKey, type TabMenuTarget } from "../../sidebar-navigation.js";
import { PROVIDER_LABELS, type TabStatus } from "../../state.js";
import type { PrCheck, PrState } from "../../../shared/ipc.js";
import type { PetInfo } from "../../../shared/pets.js";

/** Puts the cursor in the open chat's prompt. */
export function focusPrompt(): void {
  [...document.querySelectorAll<HTMLElement>('.pearl-editor :is(textarea:not(:disabled), .cm-content[aria-disabled="false"])')]
    .find((prompt) => prompt.checkVisibility({ visibilityProperty: true }))
    ?.focus();
}

/** What a row's own buttons ask for; one stable function, so rows stay memoised. */
export type RowAct = (what: "snooze" | "settle" | "restore" | "jump", id: string, from: HTMLElement, keyboard: boolean) => void;

export interface RowProps {
  id: string;
  chatId: string | undefined;
  title: string;
  status: TabStatus;
  provider: ProviderId | undefined;
  workflow: boolean;
  running: boolean;
  computer: boolean;
  /** Where it runs, when that isn't where its project's folder is. */
  machine: string | undefined;
  remote: boolean;
  pinned: boolean;
  attention: Attention | undefined;
  /** A finished subthread says how it ended, though the user need not look. */
  ended: Attention | undefined;
  pet: PetInfo | undefined;
  time: string;
  /** What its last turn left behind. */
  result: string | undefined;
  /** The one of those facts the row shows. */
  fact: string | undefined;
  factBad: boolean;
  /** What it asks or why it failed, under the title. */
  line: string | undefined;
  projectName: string | undefined;
  branch: PrState | undefined;
  branchLabel: string;
  checks: PrCheck[] | undefined;
  active: boolean;
  tabStop: boolean;
  menuOpen: boolean;
  nested: "mid" | "last" | undefined;
  subthreadCount: number;
  subthreadsCollapsed: boolean;
  subthreadsActive: boolean;
  subthreadsRunning: number;
  subthreadsAttention: Attention | undefined;
  /** A subthread that needs the user, opened from its parent's slot. */
  jumpTitle: string | undefined;
  jumpLabel: string | undefined;
  jumpKind: Attention | undefined;
  saved: boolean;
  draggable: boolean;
  canSnooze: boolean;
  canSettle: boolean;
  /** "Reopen" a settled chat, "Wake" a snoozed one. */
  restore: "Reopen" | "Wake" | undefined;
  /** Its snooze menu is open, so its buttons stay. */
  snoozing: boolean;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onMarkUnread?: ((id: string, savedChatId?: string) => void) | undefined;
  onMenu: (target: TabMenuTarget, savedChatId?: string) => void;
  onToggleSubthreads: (chatId: string) => void;
  act: RowAct;
}

export const Row = memo(function Row(p: RowProps) {
  const waiting = p.attention !== undefined && isWaiting(p.attention);
  const hasSubthreads = p.subthreadCount > 0 && p.chatId !== undefined;
  const noun = p.subthreadCount === 1 ? "subthread" : `${p.subthreadCount} subthreads`;
  const subthreadsLabel = `${p.subthreadsCollapsed ? "Expand" : "Collapse"} ${noun}`;
  const petState = p.pet && listPetState(p.running, p.attention);
  const kind = p.attention ?? p.ended;
  const menu = (row: HTMLElement, at?: { x: number; y: number }) => {
    const box = row.getBoundingClientRect();
    p.onMenu(
      { tabId: p.id, ...(at ? {} : { keyboard: true }), x: at?.x ?? box.left + 12, y: at?.y ?? box.bottom },
      p.saved ? p.chatId : undefined,
    );
  };
  return (
    <div
      role="tab"
      className="row"
      aria-selected={p.active}
      aria-description={[
        p.provider && PROVIDER_LABELS[p.provider],
        p.attention ? ATTENTION_DESCRIPTIONS[p.attention] : p.running ? "Working" : p.status === "error" ? "Error" : undefined,
        p.pinned && "Pinned",
        p.branchLabel,
        hasSubthreads && subthreadsLabel,
        p.subthreadsAttention && `Subthread ${ATTENTION_DESCRIPTIONS[p.subthreadsAttention].toLowerCase()}`,
      ].filter(Boolean).join(". ") || undefined}
      aria-keyshortcuts={["Shift+F10", !p.saved && "Delete", p.canSettle && "E", p.canSnooze && "S", p.onMarkUnread && "U"].filter(Boolean).join(" ")}
      data-active={p.active}
      data-busy={p.snoozing ? "" : undefined}
      data-draft={p.status === "draft"}
      data-line={p.line !== undefined ? "" : undefined}
      data-menu-open={p.menuOpen}
      data-nested={p.nested}
      data-pinned={p.pinned}
      data-saved-chat={p.saved ? p.chatId : undefined}
      data-shelf-id={p.id}
      data-slide={p.id}
      data-tab-id={p.saved ? undefined : p.id}
      data-unread={p.attention !== undefined && !waiting}
      data-waiting={waiting}
      draggable={p.draggable}
      tabIndex={p.tabStop ? 0 : -1}
      title={[
        p.title,
        [p.projectName, p.provider && PROVIDER_LABELS[p.provider], p.machine !== undefined && `on ${p.machine}`].filter(Boolean).join(", "),
        p.branchLabel.replaceAll(" · ", ", "),
        p.result,
        p.line,
        p.attention && ATTENTION_DESCRIPTIONS[p.attention],
      ].filter(Boolean).join("\n")}
      onClick={(event) => {
        // Draggable rows need native mousedown, so give up the pointer's focus here.
        if (event.detail) event.currentTarget.blur();
        p.onActivate(p.id);
        // The chat already open doesn't change, so nothing else puts the cursor back.
        if (p.active && event.detail) focusPrompt();
      }}
      onMouseDown={(event) => { if (!p.draggable) event.preventDefault(); }}
      onAuxClick={(event) => { if (!p.saved && event.button === 1) p.onClose(p.id); }}
      onContextMenu={(event) => {
        event.preventDefault();
        // From the keyboard there's no pointer: open at the row instead.
        menu(event.currentTarget, event.clientX === 0 && event.clientY === 0 ? undefined : { x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        if (hasSubthreads && event.target === event.currentTarget
          && ((event.key === "ArrowLeft" && !p.subthreadsCollapsed) || (event.key === "ArrowRight" && p.subthreadsCollapsed))) {
          event.preventDefault();
          p.onToggleSubthreads(p.chatId!);
          return;
        }
        if (p.saved && event.key === "Delete") return;
        onTabKey(event, p.id, {
          onActivate: p.onActivate,
          onClose: p.onClose,
          onMenu: (target) => p.onMenu(target, p.saved ? p.chatId : undefined),
          onSettle: p.canSettle ? () => p.act("settle", p.id, event.currentTarget, true) : undefined,
          onSnooze: p.canSnooze ? () => p.act("snooze", p.id, event.currentTarget, true) : undefined,
          onMarkUnread: p.onMarkUnread ? () => p.onMarkUnread!(p.id, p.saved ? p.chatId : undefined) : undefined,
        });
      }}
    >
      {petState !== undefined && <span className="row-pet"><ListPet pet={p.pet!} state={petState} /></span>}
      <span className="row-title">{p.status === "draft" ? "New chat" : p.title}</span>
      {p.pinned && <Pin role="img" aria-label="Pinned" className="row-pin" size={12} />}
      <span className="row-marks">
        {p.checks !== undefined && p.checks.length > 0 && (
          <span
            role="img"
            className="row-checks"
            data-failing={p.checks.some((check) => check.state === "failed") ? "" : undefined}
            aria-label={p.checks.map((check) => `${check.name} ${check.state}`).join(", ")}
            title={p.checks.map((check) => `${check.name} ${check.state}`).join(", ")}
          >
            {p.checks.slice(0, 6).map((check) => <i data-state={check.state} key={check.name} />)}
          </span>
        )}
        {p.workflow && <span role="img" aria-label="Workflow" title="Workflow"><Workflow size={12} /></span>}
        {p.branch !== undefined && !p.checks?.length && (
          <span role="img" className="row-branch" data-pr={p.branch} aria-label={p.branchLabel} title={p.branchLabel.replaceAll(" · ", ", ")}><GitBranch size={12} /></span>
        )}
        {p.computer && <span role="img" aria-label="Using the computer" title="Using the computer"><Monitor size={12} /></span>}
        {p.machine !== undefined && (
          <span role="img" aria-label={`On ${p.machine}`} title={`On ${p.machine}`}>{p.remote ? <Server size={12} /> : <Laptop size={12} />}</span>
        )}
      </span>
      {hasSubthreads && (
        <ItemButton
          kind="trigger"
          aria-expanded={!p.subthreadsCollapsed}
          aria-label={subthreadsLabel}
          className="row-agents"
          data-active={p.subthreadsCollapsed && p.subthreadsActive}
          tabIndex={-1}
          title={p.subthreadsRunning > 0 ? `${subthreadsLabel}, ${p.subthreadsRunning} working` : subthreadsLabel}
          onClick={(event) => {
            event.stopPropagation();
            p.onToggleSubthreads(p.chatId!);
          }}
        >
          {p.subthreadCount}
          <ChevronRight size={12} />
        </ItemButton>
      )}
      {p.jumpLabel !== undefined ? (
        <ItemButton
          kind="inline"
          className="row-state"
          data-kind={p.jumpKind}
          aria-label={`Open ${p.jumpTitle}, ${p.jumpLabel}`}
          title={`Open ${p.jumpTitle}`}
          onClick={(event) => {
            event.stopPropagation();
            p.act("jump", p.id, event.currentTarget, false);
          }}
        >
          {p.jumpLabel}
        </ItemButton>
      ) : (
        <span className="row-state" data-bad={p.factBad ? "" : undefined} data-kind={kind ?? (p.running ? "working" : undefined)}>
          {kind && kind !== "done" ? ATTENTION_LABELS[kind] : p.running || (p.subthreadsRunning > 0 && p.subthreadsCollapsed) ? <Loader2 className="spin" size={14} /> : p.fact ?? p.time}
        </span>
      )}
      <span className="row-actions" onClick={(event) => event.stopPropagation()} onMouseDown={(event) => event.preventDefault()}>
        {p.restore !== undefined && (
          <ItemButton kind="inline" className="row-restore" onClick={(event) => p.act("restore", p.id, event.currentTarget, false)}>{p.restore}</ItemButton>
        )}
        {p.canSnooze && (
          <IconButton size="xs" aria-label="Snooze chat" title="Snooze" aria-haspopup="menu" aria-expanded={p.snoozing}
            onPointerDown={(event) => { if (p.snoozing) event.stopPropagation(); }}
            onClick={(event) => p.act("snooze", p.id, event.currentTarget, event.detail === 0)}>
            <Clock3 size={14} />
          </IconButton>
        )}
        {p.canSettle && (
          <IconButton size="xs" aria-label="Settle" title="Settle" onClick={(event) => p.act("settle", p.id, event.currentTarget, false)}><Check size={14} /></IconButton>
        )}
      </span>
      {p.line !== undefined && <span className="row-line">{p.line}</span>}
    </div>
  );
});
