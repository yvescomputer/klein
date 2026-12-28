import { useContext, type RefObject } from "react";
import { X } from "../../icons/index.js";
import { Button, IconButton, ItemButton } from "../../controls.js";
import { RevealContext } from "../../find-reveal.js";
import { whereItStopped } from "../../return-line.js";
import { formatAge, type Tab } from "../../state.js";
import type { ChatChecklist, ChecklistStep } from "../../../shared/checklists.js";

interface Props {
  tab: Tab;
  checklist: ChatChecklist | undefined;
  since: number;
  thread: RefObject<HTMLElement | null>;
  /** Lets go of the end of the chat, so going to the message isn't undone. */
  onLeaveEnd: () => void;
  onReview: () => void;
  onRunStep?: ((tabId: string, step: ChecklistStep) => void) | undefined;
  onDismiss: () => void;
}

/** Back after a while: what was asked last, how it ended, what is next, and the way to each. */
export function ReturnLine({ tab, checklist, since, thread, onLeaveEnd, onReview, onRunStep, onDismiss }: Props) {
  const bus = useContext(RevealContext);
  const at = whereItStopped(tab, checklist);
  if (at === undefined) return null;
  const { step } = at;

  const showAsked = () => {
    onLeaveEnd();
    // In a long chat the message may not be drawn yet: ask for its turn, with its work left folded.
    bus?.reveal({ chain: [], segment: at.askedId, start: 0, length: 0 });
    let tries = 0;
    const look = () => {
      const message = thread.current?.querySelector(`[data-find="${CSS.escape(at.askedId)}"]`);
      if (!message && ++tries < 30) return void requestAnimationFrame(look);
      bus?.settle();
      // In one move: a smooth one starts at the end, where the chat would take up following again.
      message?.scrollIntoView({ block: "center", behavior: "instant" });
    };
    look();
  };

  const ended = at.ended?.replaceAll(" · ", ", ");
  const lastHere = <span className="return-since">Last here {formatAge(Date.now() - since, true)}</span>;
  return (
    <div aria-label="Where you left off" className="return-line" role="note">
      <dl>
        <dt>You asked</dt>
        <dd>
          <ItemButton kind="inline" title="Go to this message" onClick={showAsked}>{at.asked}</ItemButton>
          {ended === undefined && lastHere}
        </dd>
        {ended !== undefined && (
          <>
            <dt>Since then</dt>
            <dd>
              {at.files > 0 && tab.local
                ? <ItemButton kind="inline" title="Review changes" onClick={onReview}>{ended}</ItemButton>
                : <span>{ended}</span>}
              {lastHere}
            </dd>
          </>
        )}
        {at.next !== undefined && (
          <>
            <dt>Next</dt>
            <dd>
              <span>{at.next}</span>
              {step !== undefined && onRunStep !== undefined && (
                <Button size="sm" variant="link" title="Ask the agent to do this step" onClick={() => onRunStep(tab.id, step)}>Continue</Button>
              )}
            </dd>
          </>
        )}
      </dl>
      <IconButton size="xs" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}><X size={12} /></IconButton>
    </div>
  );
}
