// The composer. Everything attached to it (running agents, the checklist, the
// queue) shares one tab on its top edge, like the one that says where a new chat
// runs. The stash stands over all of it, at the right. What the chat has used is
// in its context (context.tsx), not here.

import { useState, type ReactNode } from "react";
import { Collapse } from "../collapse.js";
import { ItemButton } from "../controls.js";
import { ChevronDown } from "../icons/index.js";
import type { ComposerLayoutProps } from "./layout-props.js";

/** Each list starts folded when it appears, unless it is `startOpen`, and stays as the user left it until it empties. */
export function DockSection({ label, title, action, startOpen = false, children }: {
  label: string;
  title: string;
  action?: ReactNode;
  startOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <>
      <div className="tab-line">
        <ItemButton kind="disclosure" className="tab-head" aria-expanded={open} title={title} onClick={() => setOpen(!open)}>
          {label}
          <ChevronDown aria-hidden="true" className="dock-caret" data-open={open} size={12} />
        </ItemButton>
        {action}
      </div>
      <Collapse open={open}>{children}</Collapse>
    </>
  );
}

export function ComposerLayout(p: ComposerLayoutProps) {
  const hero = p.variant === "hero";
  return (
    <div className="composer-shell" data-variant={p.variant} ref={p.rootRef} onKeyDownCapture={p.onKeyDownCapture}>
      {!hero && <div className="composer-fade" />}
      <div className="composer-content">
        {p.stash}
        {p.pet}
        {hero && p.suggestions}
        <div className="composer-dock-row">
          <div className="composer-docks">
            {p.connection}
            {p.banner}
            {p.queue}
          </div>
        </div>
        {p.tray}
        <section className="pearl" data-compact={p.compact} data-disabled={p.disabled ? "true" : "false"} data-tray={p.hasTray ? "true" : "false"} data-dragging={p.dragging}>
          {p.context}
          {p.errors}
          <div className="pearl-editor" data-drop-label={p.dropLabel}>
            {!hero && p.suggestions}
            {p.editor}
            {p.vim}
          </div>
          <div className="pearl-controls">
            <div className="pearl-leading">
              {p.attach}
              {p.model}
              {p.liveUi}
            </div>
            <div className="pearl-trailing">
              {p.permission}
              {p.queueButton}
              {/* Keep Stop at the outer edge, even when a follow-up is ready. */}
              {p.send}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
