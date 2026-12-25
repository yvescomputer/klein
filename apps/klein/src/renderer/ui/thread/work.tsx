// A turn's own line, the note where one agent hands over to another, and a
// request once it is answered.

import { memo, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { ProviderId } from "@klein-kit/core";
import { ArrowRight, ChevronDown, CloudOff, ShieldQuestion, Terminal } from "../../icons/index.js";
import { PROVIDER_LABELS } from "../../../shared/ipc.js";
import { BrandIcon, PROVIDER_BRANDS } from "../../brand-icons.js";
import { Button, ItemButton } from "../../controls.js";
import { revealId, useReveal } from "../../find-reveal.js";
import { Collapse } from "../../collapse.js";
import { formatDuration, PermissionCard } from "../../items.js";
import { OrbIcon } from "../../orb.js";
import type { TurnOutcome } from "../../timeline.js";
import { useSecondClock } from "./meta.js";

interface TurnWorkProps {
  running: boolean;
  startedAt: number | undefined;
  /**
   * The live counter's start on this machine's clock, when `startedAt` and
   * `endedAt` came from a server's (whose clock may differ).
   */
  runningSince?: number | undefined;
  endedAt: number | undefined;
  /** The prompt is held until the chat's server is back (or, settled, never got there). */
  waiting?: boolean;
  count: number;
  outcome?: TurnOutcome | undefined;
  /** An approval in the work is waiting for an answer. */
  awaiting?: boolean;
  /** Quiet note on settled work on how its tests went and the subagents it ran. */
  agentsSummary?: string | undefined;
  /** What it is doing right now. Shown while the work is folded; open, the last row says it. */
  step?: string | undefined;
  /** The prompt's id: find in chat opens the work to show a match in it. */
  findId?: string;
  children: ReactNode;
}

/** Holds the tick, so the work under it never redraws with the clock. */
const TurnLabel = memo(function TurnLabel({ running, waiting, startedAt, runningSince, endedAt, outcome, step }:
  Pick<TurnWorkProps, "running" | "startedAt" | "runningSince" | "endedAt" | "outcome" | "step"> & { waiting: boolean }) {
  const now = useSecondClock(running && !waiting && runningSince !== undefined);
  const elapsed = running && runningSince !== undefined && now - runningSince >= 1000 ? formatDuration(now - runningSince) : undefined;
  const took = startedAt !== undefined && endedAt !== undefined ? formatDuration(endedAt - startedAt) : undefined;
  const stepping = running && !waiting && step !== undefined;
  const label = running
    ? waiting ? "Waiting for the server…" : step ?? (elapsed !== undefined ? `Working for ${elapsed}` : "Working…")
    : waiting ? "Not sent"
      : outcome === undefined ? (took !== undefined ? `Worked for ${took}` : "Worked")
        : `${outcome === "failed" ? "Failed" : "Stopped"}${took !== undefined ? ` after ${took}` : ""}`;
  return (
    <>
      <span className={`turnwork-label${running ? " shimmer-text" : ""}`} key={stepping ? step : running ? "working" : "done"} title={stepping ? step : undefined}>
        {label}
      </span>
      {stepping && elapsed !== undefined && <span className="turnwork-meta">{elapsed}</span>}
    </>
  );
});

/**
 * A turn's work behind its duration. Open while it runs, folded once the reply
 * lands. An approval holds it open, and so does opening a row in it; rows keep
 * their state once one has been touched.
 */
export const TurnWork = memo(function TurnWork({
  running, startedAt, runningSince = startedAt, endedAt, waiting = false, count, outcome, awaiting = false, agentsSummary, step, findId, children,
}: TurnWorkProps) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const [touched, setTouched] = useState(false);
  useReveal(findId !== undefined ? revealId.turn(findId) : undefined, () => setUserOpen(true));
  useEffect(() => {
    if (awaiting) setUserOpen(null);
  }, [awaiting]);
  const open = (awaiting || (userOpen ?? running)) && count > 0;
  return (
    <div className="turnwork" data-running={running ? "true" : "false"} {...(!running && outcome !== undefined ? { "data-outcome": outcome } : {})}>
      <ItemButton
        kind="disclosure"
        {...(count > 0 ? { "aria-expanded": open } : {})}
        className="turnwork-head"
        disabled={count === 0 || awaiting}
        onClick={() => setUserOpen(!open)}
      >
        {running ? <OrbIcon state="working" /> : waiting && <CloudOff size={14} />}
        <TurnLabel endedAt={endedAt} outcome={outcome} running={running} runningSince={runningSince} startedAt={startedAt} step={open ? undefined : step} waiting={waiting} />
        {!running && agentsSummary !== undefined && <span className="turnwork-meta">{agentsSummary.replaceAll(" · ", ", ")}</span>}
        {count > 0 && !awaiting && <ChevronDown className="turnwork-caret" data-open={open ? "true" : "false"} size={12} />}
      </ItemButton>
      <Collapse keep={touched} open={open}>
        <div
          className="turnwork-body"
          onClickCapture={(event) => {
            // Only opening a row counts as reading; answering or copying does not hold the work open.
            const target = event.target as Element;
            if (target.closest("[aria-expanded]") === null || target.closest(".permission") !== null) return;
            setTouched(true);
            if (running) setUserOpen((value) => value ?? true);
          }}
        >
          {children}
        </div>
      </Collapse>
    </div>
  );
});

interface HandoffProps {
  from: ProviderId;
  to: ProviderId;
  pending?: boolean;
  onCancel?: () => void;
}

export function ContextHandoff({ from, to, pending = false, onCancel }: HandoffProps) {
  return (
    <div className={pending ? "context-handoff context-handoff-next" : "context-handoff"}>
      <span className="context-handoff-label" role={pending ? "status" : undefined}>
        <span>{!pending ? "Continued by" : onCancel ? "Hands over on send" : "Switching agents…"}</span>
        <span className="context-handoff-route">
          {pending && <><BrandIcon brand={PROVIDER_BRANDS[from]} />{PROVIDER_LABELS[from]}<ArrowRight aria-label="to" size={12} /></>}
          <BrandIcon brand={PROVIDER_BRANDS[to]} />
          {PROVIDER_LABELS[to]}
          {!pending && <span className="context-handoff-from">after {PROVIDER_LABELS[from]}</span>}
        </span>
      </span>
      {pending && onCancel !== undefined && (
        <Button size="sm" variant="ghost" aria-label="Cancel context handoff" onClick={onCancel}>Cancel</Button>
      )}
    </div>
  );
}

type PermissionProps = ComponentProps<typeof PermissionCard>;

/** Waiting, a request is a card. Answered, it is a step like the others, its full text a click away. */
export const Permission = memo(function Permission(props: PermissionProps) {
  const { item } = props;
  const { request } = item;
  const [open, setOpen] = useState(false);
  const own = item.computer !== undefined || (request.kind === "question" && (request.questions?.length ?? 0) > 0);
  if (own || item.resolved === undefined) return <PermissionCard {...props} />;
  const answer = item.expired === true ? "Not answered"
    : item.resolved === "deny" ? "Denied"
      : item.scope === "session" ? "Allowed for this chat"
        : item.scope === "project" ? "Allowed in this project" : "Allowed once";
  const what = request.command ?? request.detail;
  const Icon = request.command ? Terminal : ShieldQuestion;
  return (
    <div className="answered" data-request-id={open ? undefined : request.id}>
      <ItemButton kind="disclosure" aria-expanded={open} className="workgroup-head" onClick={() => setOpen(!open)} title={what}>
        <Icon className="workgroup-icon" size={14} />
        <span className="answered-line">
          <span>{answer}</span>
          <span className={request.command ? "answered-what mono" : "answered-what"}>{(what ?? request.title).split("\n")[0]}</span>
        </span>
        <ChevronDown aria-hidden="true" className="workgroup-caret" data-open={open ? "true" : "false"} size={12} />
      </ItemButton>
      <Collapse open={open}><PermissionCard {...props} /></Collapse>
    </div>
  );
});
