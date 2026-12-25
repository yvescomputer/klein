import { X } from "../../icons/index.js";
import { IconButton } from "../../controls.js";
import { whereItStopped } from "../../return-line.js";
import { formatAge } from "../../state.js";
import type { TimelineItem } from "../../timeline.js";
import type { ChatChecklist } from "../../../shared/checklists.js";

interface Props {
  items: readonly TimelineItem[];
  checklist: ChatChecklist | undefined;
  since: number;
  onDismiss: () => void;
}

/** Back after a day or more: what was asked last, how it ended, what is next. */
export function ReturnLine({ items, checklist, since, onDismiss }: Props) {
  const at = whereItStopped(items, checklist);
  if (at === undefined) return null;
  return (
    <div aria-label="Where you left off" className="return-line" role="note">
      <span>
        {`Last here ${formatAge(Date.now() - since, true)}. You asked `}
        <b>{at.asked}</b>
        {`. ${at.ended.replaceAll(" · ", ", ")}.`}
        {at.next !== undefined && <> Next: <b>{at.next}</b></>}
      </span>
      <IconButton size="xs" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}><X size={12} /></IconButton>
    </div>
  );
}
