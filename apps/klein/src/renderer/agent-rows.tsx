import { Check, CircleStop, X } from "./icons/index.js";
import { ItemButton } from "./controls.js";
import type { AgentEntry } from "./agents.js";
import { revealId, type RevealBus } from "./find-reveal.js";
import { countTools, currentActivity, formatDuration, subagentIcon, subagentLabel } from "./items.js";
import { OrbIcon, REASONING_ORB_STATE, TOOL_ORB_STATE } from "./orb.js";
import { Facts } from "./facts.js";

/** How long a shown card holds still while the folds above it finish easing open. */
const ANCHOR_MS = 600;
/** How long the request stands once the card is drawn: one that just mounted only listens a moment later. */
const HEAR_MS = 100;
/** How long a shown card stays lit. */
const FLASH_MS = 1200;

/** Brings an agent's card into view, open. */
export function showAgent(thread: HTMLElement, bus: RevealBus, entry: AgentEntry): void {
  const id = entry.item.id;
  showInWork(thread, bus, [...entry.chain, revealId.agent(id)], `${id}:task`, () =>
    thread.querySelector<HTMLElement>(`[data-agent="${CSS.escape(id)}"]`));
}

/** Brings one tool call's row into view, open. `chain` are the folds it sits behind, and its own. */
export function showCall(thread: HTMLElement, bus: RevealBus, chain: readonly string[], id: string): void {
  showInWork(thread, bus, chain, `${id}:detail`, () => thread.querySelector<HTMLElement>(`.work-entry[data-call="${CSS.escape(id)}"]`));
}

/**
 * Opens the folds something in a turn's work sits behind, waits for it to be
 * drawn, scrolls it near the top of the thread, and holds it there while the
 * rows around it ease open.
 */
function showInWork(thread: HTMLElement, bus: RevealBus, chain: readonly string[], segment: string, find: () => HTMLElement | null): void {
  bus.reveal({ chain, segment, start: 0, length: 0 });
  let tries = 0;
  let anchored: { y: number; until: number } | null = null;
  let heard = false;
  const settle = () => {
    if (!heard) bus.settle();
    heard = true;
  };
  let frame = 0;
  const letGo = () => {
    settle();
    anchored = null;
    cancelAnimationFrame(frame);
    thread.removeEventListener("wheel", letGo);
    thread.removeEventListener("pointerdown", letGo);
  };
  thread.addEventListener("wheel", letGo, { passive: true });
  thread.addEventListener("pointerdown", letGo);
  const tick = () => {
    const card = find();
    if (anchored !== null) {
      if (card === null || performance.now() > anchored.until) return letGo();
      if (performance.now() > anchored.until - ANCHOR_MS + HEAR_MS) settle();
      const y = card.getBoundingClientRect().top;
      if (Math.abs(y - anchored.y) > 0.5) thread.scrollTop += y - anchored.y;
      frame = requestAnimationFrame(tick);
      return;
    }
    // Rows mount a frame or two after they're opened.
    if (card === null || card.closest('.expand[data-open="false"]') !== null) {
      tries += 1;
      if (tries < 45) frame = requestAnimationFrame(tick);
      else letGo();
      return;
    }
    const box = thread.getBoundingClientRect();
    // At first there may be too little below it to scroll that far: the folds are still opening.
    const y = box.top + box.height / 4;
    thread.scrollTop += card.getBoundingClientRect().top - y;
    card.dataset["flash"] = "true";
    setTimeout(() => delete card.dataset["flash"], FLASH_MS);
    anchored = { y, until: performance.now() + ANCHOR_MS };
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
}

function StatusGlyph({ entry }: { entry: AgentEntry }) {
  const { item } = entry;
  if (item.status === "running") {
    const activity = currentActivity(item);
    return <OrbIcon state={activity?.toolKind !== undefined ? TOOL_ORB_STATE[activity.toolKind] : REASONING_ORB_STATE} />;
  }
  if (item.status === "error") return <X size={14} />;
  if (item.status === "canceled") return <CircleStop size={14} />;
  return <Check size={14} />;
}

export function AgentRow({ entry, now, onShow }: { entry: AgentEntry; now: number; onShow: (entry: AgentEntry) => void }) {
  const { item, parent } = entry;
  const running = item.status === "running";
  const Icon = subagentIcon(item);
  const tools = countTools(item.items);
  const end = item.endedAt ?? (running ? now : undefined);
  const elapsed = end !== undefined ? formatDuration(end - item.startedAt) : undefined;
  const activity = running ? currentActivity(item) : undefined;
  const meta = [tools > 0 ? `${tools} ${tools === 1 ? "tool" : "tools"}` : null, elapsed].filter(Boolean).join(" · ");
  return (
    <ItemButton
      kind="row"
      className="agents-row"
      aria-description={running ? "Running" : item.status === "success" ? "Completed" : undefined}
      data-status={item.status}
      onClick={() => onShow(entry)}
      title={item.task}
    >
      <span className="agents-row-status">
        <StatusGlyph entry={entry} />
      </span>
      <span className="agents-row-main">
        <span className="agents-row-line">
          <Icon className="agents-row-kind" size={12} />
          <span className="agents-row-name">{subagentLabel(item)}</span>
          {parent !== undefined && <span className="agents-row-parent">in {subagentLabel(parent)}</span>}
          {item.status === "error" && <span className="agents-row-failed">Failed</span>}
          {item.status === "canceled" && <span className="agents-row-stopped">Stopped</span>}
          {meta !== "" && <span className="agents-row-meta"><Facts text={meta} /></span>}
        </span>
        {item.task !== undefined && item.task !== "" && <span className="agents-row-task">{item.task}</span>}
        {activity !== undefined && (
          <span className="agents-row-activity">
            {activity.label}
            {activity.detail !== undefined && activity.detail !== "" && (
              <span className="agents-row-detail"> {activity.detail}</span>
            )}
          </span>
        )}
      </span>
    </ItemButton>
  );
}
