import type { WorkflowStepStatus } from "../shared/ipc.js";

/**
 * How far the line has grown, from 0 at the first step to 1 at the last one
 * that has started. Pending steps past that stay unwired.
 */
export function railReach(steps: readonly { status: WorkflowStepStatus }[]): number {
  if (steps.length <= 1) return 1;
  let last = 0;
  steps.forEach((step, index) => {
    if (step.status !== "pending") last = index;
  });
  return last / (steps.length - 1);
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "Two steps";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The line under the rail when two steps edited the same files. */
export function conflictLine(labels: readonly string[], paths: readonly string[]): string {
  const shown = paths.slice(0, 4);
  const more = paths.length > shown.length ? ` and ${paths.length - shown.length} more` : "";
  const files = shown.length > 0 ? `${shown.join(", ")}${more}` : "the same files";
  return `${joinNames(labels)} edited ${files}. Reconciling.`;
}
