import type { CSSProperties } from "react";
import type { WorkflowConflict, WorkflowStepState } from "./workflow-state.js";
import { ROLE_LABELS, stepName } from "./workflow-state.js";
import { conflictLine, railReach } from "./step-progress.js";

/**
 * The run as a line of nodes, one per step. The line grows as steps start,
 * and the one working now pulses. A file overlap lights the steps that
 * touched it. Nothing here is about git: it is the run itself.
 */
export function StepRail({ steps, conflict }: { steps: readonly WorkflowStepState[]; conflict?: WorkflowConflict }) {
  if (steps.length === 0) return null;
  const reach = railReach(steps);
  const involved = new Set(conflict?.steps ?? []);
  const labels = (conflict?.steps ?? []).flatMap((id) => {
    const step = steps.find((entry) => entry.id === id);
    return step !== undefined ? [stepName({ steps }, step)] : [];
  });
  return (
    <div className="step-rail-wrap">
      <ol className="step-rail" style={{ "--steps": steps.length } as CSSProperties}>
        <span aria-hidden="true" className="step-rail-track">
          <span className="step-rail-fill" style={{ transform: `scaleX(${reach})` }} />
        </span>
        {steps.map((step) => (
          <li
            className="step-rail-item"
            data-conflict={involved.has(step.id) ? "true" : "false"}
            data-status={step.status}
            key={step.id}
          >
            <span className="step-rail-node" />
            <span className="step-rail-label">{ROLE_LABELS[step.role]}</span>
          </li>
        ))}
      </ol>
      {conflict !== undefined && labels.length > 0 && (
        <p className="step-rail-conflict">{conflictLine(labels, conflict.paths)}</p>
      )}
    </div>
  );
}
