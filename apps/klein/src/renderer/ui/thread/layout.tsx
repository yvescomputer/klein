import { useContext } from "react";
import type { ChatLayoutProps } from "../layout-props.js";
import { AsideHost, PaneAside } from "../aside-host.js";
import { useParkedPane } from "../../parked-pane.js";
import { ThreadScrim } from "./scrim.js";

/** One chat: the thread, and what floats over it. */
export function ChatLayout({ rootRef, active, hasHistory, announce, thread, findBar, sideChat, jump, footer }: ChatLayoutProps) {
  const { host, docked } = useContext(AsideHost);
  useParkedPane(rootRef, active);
  return (
    <PaneAside.Provider value={active && docked ? host : null}>
      <div
        className="chat"
        data-active={active ? "true" : "false"}
        data-has-history={hasHistory ? "true" : undefined}
        ref={rootRef}
      >
        {announce}
        {hasHistory && <ThreadScrim active={active} />}
        {thread}
        {/* Text going out of focus as it passes under the bar: three steps of blur, each deeper and shorter. */}
        <div aria-hidden="true" className="haze"><i /><i /><i /></div>
        {findBar}
        {/* The side chat is placed and dragged within its parent, which leaves the bar out. */}
        {sideChat && <div className="side-room">{sideChat}</div>}
        {jump}
        {footer}
      </div>
    </PaneAside.Provider>
  );
}
