import { useRef } from "react";
import { useMinuteClock } from "../hooks.js";
import { useParkedPane } from "../parked-pane.js";
import { greeting } from "./greeting.js";
import type { StartLayoutProps } from "./layout-props.js";

/** A new chat: the time of day, the composer, and nothing else until there is something to say. */
export function StartLayout({ active, starting, announce, composer, agentHelp, status, archived }: StartLayoutProps) {
  const now = useMinuteClock();
  const pane = useRef<HTMLDivElement>(null);
  useParkedPane(pane, active);
  return (
    <div className="start" data-active={active ? "true" : "false"} ref={pane}>
      {announce}
      <div className="start-inner" aria-busy={starting} {...(starting ? { inert: "" } : {})}>
        <h1 className="start-greeting">{greeting(new Date(now))}</h1>
        {composer}
        <div className="start-after">
          {agentHelp}
          {status}
          {archived}
        </div>
      </div>
    </div>
  );
}
