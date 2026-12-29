import { useState, type ReactNode } from "react";
import { Collapse } from "./collapse.js";
import { ItemButton } from "./controls.js";
import { revealId, useReveal } from "./find-reveal.js";
import { ChevronDown } from "./icons/index.js";

/**
 * What asks the user before work goes on, on one line: what it is, the start
 * of what it would do, and the answers. All of it is a click on the line away,
 * right under it, so nothing is ever allowed unseen.
 */
export function AskLine({
  label, icon, title, summary, code = false, warning = false, stat, details, note, actions, busy, requestId, kind, findId,
}: {
  label: string;
  icon: ReactNode;
  /** Whole once the line is unfolded. */
  title: string;
  /** The start of what is asked, cut off where the line ends. */
  summary?: string | undefined;
  /** The summary is a command. */
  code?: boolean;
  /** The summary is a reason to look twice. */
  warning?: boolean;
  /** Short and always whole, after the summary. */
  stat?: ReactNode;
  /** Everything, for the unfolded line. Without it the line has nothing to open. */
  details?: ReactNode;
  /** Why Klein asks, when that isn't the request itself. Always whole, under the line. */
  note?: string | undefined;
  actions: ReactNode;
  busy?: boolean | undefined;
  requestId?: string;
  kind?: string;
  /** The row find knows this by. */
  findId?: string;
}) {
  const [open, setOpen] = useState(false);
  const opens = Boolean(details);
  // Find opens the line for a match past where it is cut off.
  useReveal(findId && revealId.fold(`${findId}:title`), () => setOpen(true));
  useReveal(findId && revealId.fold(`${findId}:command`), () => setOpen(true));
  // A title that repeats the command gives its place to it until the line opens.
  const repeats = summary !== undefined && summary !== "" && title.includes(summary);
  return (
    <div
      aria-busy={busy}
      aria-label={label}
      className="permission ask"
      data-kind={kind}
      data-request-id={requestId}
      role="group"
    >
      <div className="ask-row">
        <ItemButton
          kind="disclosure"
          className="ask-what"
          disabled={!opens}
          onClick={() => setOpen(!open)}
          {...(opens ? { "aria-expanded": open } : {})}
        >
          {icon}
          {(open || !repeats) && <span className="ask-title" data-find={findId && `${findId}:title`}>{title}</span>}
          {!open && summary && (
            <span className={code ? "ask-summary mono" : "ask-summary"} data-find={findId && `${findId}:command`} data-warning={warning || undefined}>
              {/* Line for line the same length, so find marks the same letters. */}
              {summary.replace(/[\r\n\t]/g, " ")}
            </span>
          )}
          {!open && stat}
          {opens && <ChevronDown aria-hidden="true" className="ask-caret" data-open={open ? "true" : "false"} size={12} />}
        </ItemButton>
        <div className="permission-actions">{actions}</div>
      </div>
      {note && <div className="ask-note">{note}</div>}
      {opens && <Collapse open={open}><div className="ask-details">{details}</div></Collapse>}
    </div>
  );
}
