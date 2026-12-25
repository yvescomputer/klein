// The chat's checklist: in the margin the steps themselves, over the composer
// one line with the step at hand, opening into the same list.

import { memo, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Check, ChevronDown, Circle, CircleDot, ListChecks, MinusCircle, PanelRightOpen, Play, X } from "../../icons/index.js";
import { checklistProgress, type ChatChecklist, type ChecklistStatus, type ChecklistStep } from "../../../shared/checklists.js";
import { IconButton, ItemButton } from "../../controls.js";
import { Collapse } from "../../collapse.js";
import { OrbIcon } from "../../orb.js";
import { PaneAside } from "../aside-host.js";

interface Props {
  checklist: ChatChecklist | undefined;
  running: boolean;
  panelOpen: boolean;
  onToggleStep: (itemId: string) => void;
  onRunStep: (step: ChecklistStep) => void;
  onOpenFile?: ((path: string) => void) | undefined;
  onOpenPanel: () => void;
}

/** Steps the margin lists before the rest fold behind a row. */
const MARGIN_STEPS = 7;

function StepIcon({ status, running }: { status: ChecklistStatus; running: boolean }) {
  switch (status) {
    case "completed": return <Check size={12} />;
    case "in_progress": return running ? <OrbIcon state="working" /> : <CircleDot size={12} />;
    case "blocked": return <AlertCircle size={12} />;
    case "skipped": return <MinusCircle size={12} />;
    default: return <Circle size={12} />;
  }
}

/** How far along, drawn instead of counted. */
function Ring({ part }: { part: number }) {
  return (
    <svg aria-hidden="true" className="cl-ring" height={12} viewBox="0 0 12 12" width={12}>
      <circle cx={6} cy={6} r={4.75} />
      <circle cx={6} cy={6} pathLength={1} r={4.75} strokeDasharray={`${part} 1`} />
    </svg>
  );
}

/** Height of the fade at the top of a list that is scrolled (`ui-strip`). */
const FADE = 24;

/** A long list opens at the step at hand, with the one before it for context. */
function showStepAtHand(list: HTMLDivElement | null) {
  const rows = [...(list?.querySelectorAll<HTMLElement>(".cl-dock-row") ?? [])];
  const at = rows.findIndex((row) => row.dataset["status"] !== "completed" && row.dataset["status"] !== "skipped");
  if (list && at > 1) list.scrollTop = rows[at - 1]!.getBoundingClientRect().top - list.getBoundingClientRect().top - FADE;
}

export const ChecklistDock = memo(function ChecklistDock({
  checklist, running, panelOpen, onToggleStep, onRunStep, onOpenFile, onOpenPanel,
}: Props) {
  const aside = useContext(PaneAside);
  const [open, setOpen] = useState(false);
  /** In the margin the steps show unless folded; a finished list starts folded. */
  const [unfolded, setUnfolded] = useState<boolean>();
  const [allSteps, setAllSteps] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<number | null>(null);
  const progress = useMemo(() => checklistProgress(checklist), [checklist]);
  const inMargin = aside !== null;
  const listRef = useCallback((list: HTMLDivElement | null) => { if (!inMargin) showStepAtHand(list); }, [inMargin]);

  // A dismissed list comes back when it changes.
  useEffect(() => {
    if (checklist === undefined) {
      setDismissedVersion(null);
      setOpen(false);
    } else if (dismissedVersion !== null && checklist.version !== dismissedVersion) {
      setDismissedVersion(null);
    }
  }, [checklist, dismissedVersion]);

  if (checklist === undefined || checklist.items.length === 0) return null;
  if (dismissedVersion === checklist.version) return null;

  const tone = progress.blocked > 0 ? "blocked" : progress.allDone ? "done" : progress.inProgress > 0 && running ? "running" : "idle";
  const title = checklist.title || "Checklist";
  const count = `${progress.done} of ${progress.total}`;
  const shown = aside === null ? open : unfolded ?? !progress.allDone;

  const actions = (
    <>
      {!panelOpen && (
        <IconButton size="xs" aria-label="Open checklist panel" onClick={onOpenPanel} title="Open checklist panel"><PanelRightOpen size={14} /></IconButton>
      )}
      {progress.allDone && !running && (
        <IconButton
          size="xs"
          aria-label="Hide completed checklist bar"
          onClick={() => {
            setOpen(false);
            setDismissedVersion(checklist.version);
          }}
          title="Hide"
        >
          <X size={14} />
        </IconButton>
      )}
    </>
  );

  const row = (step: ChecklistStep) => (
    <div className="cl-dock-row" data-status={step.status} key={step.id}>
      <ItemButton
        kind="tile"
        aria-label={step.status === "completed" ? `Mark "${step.text}" incomplete` : `Mark "${step.text}" complete`}
        className="cl-step-check"
        data-status={step.status}
        onClick={() => onToggleStep(step.id)}
      >
        <StepIcon running={running} status={step.status} />
      </ItemButton>
      <div className="cl-dock-row-main">
        <span className="cl-dock-row-text">{step.text}</span>
        {step.note !== undefined && <span className="cl-dock-row-note">{step.note}</span>}
        {step.files !== undefined && step.files.length > 0 && (
          <div className="cl-file-chips">
            {step.files.map((file) => (
              <ItemButton kind="inline" className="cl-file-chip" disabled={onOpenFile === undefined} key={file} onClick={() => onOpenFile?.(file)} title={file}>
                {file.split(/[\\/]/).pop() || file}
              </ItemButton>
            ))}
          </div>
        )}
      </div>
      {step.status !== "completed" && step.status !== "skipped" && (
        <IconButton size="sm" aria-label={`Ask agent to work on "${step.text}"`} className="cl-dock-row-run" onClick={() => onRunStep(step)} title="Work on this step">
          <Play size={12} />
        </IconButton>
      )}
    </div>
  );

  // The margin keeps the step at hand and what follows; the rest is a click away.
  const folds = aside !== null && checklist.items.length > MARGIN_STEPS;
  const at = Math.max(0, checklist.items.findIndex((step) => step.status !== "completed" && step.status !== "skipped") - 1);
  const from = folds && !allSteps ? Math.min(at, checklist.items.length - MARGIN_STEPS) : 0;
  const steps = folds && !allSteps ? checklist.items.slice(from, from + MARGIN_STEPS) : checklist.items;
  const list = steps.map((step, index) => [
    step.group !== undefined && step.group !== steps[index - 1]?.group && <div className="cl-dock-group" key={`group ${step.id}`}>{step.group}</div>,
    row(step),
  ]);

  const body = (
    <Collapse open={shown}>
      <div className="cl-dock-body">
        <div className="cl-dock-list" ref={listRef}>{list}</div>
        {folds && (
          <ItemButton kind="row" className="context-row context-more" aria-expanded={allSteps} onClick={() => setAllSteps(!allSteps)}>
            {allSteps ? "Show fewer" : `All ${checklist.items.length} steps`}
          </ItemButton>
        )}
      </div>
    </Collapse>
  );

  if (aside !== null) {
    return createPortal(
      <div aria-label="Live checklist" className="context-group cl-margin" data-tone={tone} role="region">
        <div className="context-line">
          <ItemButton kind="disclosure" aria-expanded={shown} className="context-row" onClick={() => setUnfolded(!shown)} title={title}>
            <ListChecks size={14} />
            <span className="context-name">{title}</span>
            <span className="context-value">{count}</span>
          </ItemButton>
          <div className="context-acts">{actions}</div>
        </div>
        {body}
      </div>,
      aside,
    );
  }

  // Closed, the line is the step itself; open, the list has the steps and the line their name.
  const step = open ? undefined : progress.activeStep;
  const stuck = progress.blocked > 0 && progress.inProgress === 0;
  const label = step?.text ?? (progress.allDone && !open && title === "Checklist" ? "Checklist done" : title);

  return (
    <div aria-label="Live checklist" className="cl-dock" data-open={open ? "true" : "false"} data-tone={tone} role="region">
      <div className="cl-dock-line">
        <ItemButton
          kind="disclosure"
          aria-expanded={open}
          aria-label={[title, count, step?.text].filter(Boolean).join(", ")}
          className="cl-dock-toggle"
          onClick={() => setOpen(!open)}
          title={step === undefined ? count : `${title}, ${count}\n${step.text}`}
        >
          <span className="cl-dock-mark" data-stuck={stuck ? "true" : undefined}>
            {progress.allDone ? <Check size={12} /> : stuck ? <AlertCircle size={12} /> : <Ring part={progress.done / progress.total} />}
          </span>
          <span className="cl-dock-title" data-step={step === undefined ? undefined : "true"} key={label}>{label}</span>
          <ChevronDown className="cl-dock-caret" data-open={open ? "true" : "false"} size={12} />
        </ItemButton>
        <div className="cl-dock-acts">
          {step !== undefined && !running && (
            <IconButton size="xs" aria-label={`Ask agent to work on "${step.text}"`} onClick={() => onRunStep(step)} title="Work on this step"><Play size={12} /></IconButton>
          )}
          {actions}
        </div>
      </div>
      {body}
    </div>
  );
});
