import { forwardRef, useImperativeHandle, useLayoutEffect, useId, useRef, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { X, type KleinIcon } from "./icons/index.js";
import { IconButton, ItemButton } from "./controls.js";
import { useMediaQuery, useModal } from "./hooks.js";
import { Select } from "./select.js";

type DialogProps = Omit<ComponentPropsWithoutRef<"div">, "role" | "onClose"> & {
  /** Pass undefined to lock both dismissal paths during a non-interruptible operation. */
  onClose: (() => void) | undefined;
  onEscape?: () => void;
  role?: "dialog" | "alertdialog";
  surface?: "dialog" | "workspace" | "palette";
  overlayClassName?: string;
} & ({ "aria-label": string } | { "aria-labelledby": string });

/** One focus stack and backdrop policy for prompts, settings and pickers. */
export const Dialog = forwardRef<HTMLDivElement, DialogProps>(function Dialog(
  { onClose, onEscape, role = "dialog", surface = "dialog", overlayClassName, className, ...props }, forwardedRef,
) {
  const ref = useModal(() => (onEscape ?? onClose)?.());
  useImperativeHandle(forwardedRef, () => ref.current!, [ref]);
  // Dragging selected text out of a field can also produce a click on the backdrop.
  const pressedOutside = useRef(false);
  return (
    <div
      className={["overlay", overlayClassName].filter(Boolean).join(" ")}
      data-surface={surface}
      onPointerDown={(event) => { pressedOutside.current = event.target === event.currentTarget; }}
      onClick={(event) => {
        if (event.target === event.currentTarget && (event.detail === 0 || pressedOutside.current)) onClose?.();
      }}
    >
      <div
        {...props}
        aria-modal="true"
        className={[surface, className].filter(Boolean).join(" ")}
        ref={ref}
        role={role}
        tabIndex={-1}
      />
    </div>
  );
});

export function DialogHeader({
  id, children, icon, actions, onClose, closeLabel = "Close",
}: {
  id: string;
  children: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  onClose: (() => void) | undefined;
  closeLabel?: string;
}) {
  return (
    <div className="dialog-head">
      {icon}
      <h2 className="dialog-title" id={id}>{children}</h2>
      {actions}
      <IconButton aria-label={closeLabel} disabled={!onClose} onClick={onClose} title="Close  Esc">
        <X size={16} />
      </IconButton>
    </div>
  );
}

type Destination<T> = { id: T; label: string; group?: string; icon: KleinIcon };

interface Navigation<T extends string> {
  entries: readonly Destination<T>[];
  current: T;
  filtered?: boolean;
  onSelect: (id: T) => void;
}

/** A sectioned dialog. At high zoom the page title becomes the picker, so
 * navigation, close and contextual actions remain reachable without panning. */
export function WorkspaceDialog<T extends string>({
  label, title, className, closeLabel, onClose, sidebar, children, dialogRef, scrollRef, ...nav
}: Navigation<T> & {
  label: string;
  title: string;
  className: string;
  closeLabel?: string;
  onClose: () => void;
  sidebar: ReactNode;
  children: ReactNode;
  dialogRef?: RefObject<HTMLDivElement>;
  scrollRef?: RefObject<HTMLDivElement>;
}) {
  const compact = useMediaQuery("(max-width: 620px)");
  const headingId = useId();
  const regionId = useId();
  return (
    <Dialog aria-label={label} surface="workspace" className={className} onClose={onClose} ref={dialogRef}>
      <nav aria-label={`${label} navigation`} className="workspace-nav">
        {sidebar}
        {!compact && <SectionNav {...nav} regionId={regionId} />}
      </nav>
      <div className="workspace-main">
        <DialogHeader id={headingId} closeLabel={closeLabel ?? "Close"} onClose={onClose}>
          {compact ? (
            <Select
              aria-label={`${label} section`}
              className="section-picker"
              value={nav.current}
              options={nav.entries.map(({ id, label }) => ({ value: id, label }))}
              onChange={nav.onSelect}
            />
          ) : title}
        </DialogHeader>
        <div
          aria-label={title}
          className="workspace-scroll"
          id={regionId}
          key={nav.current}
          ref={scrollRef}
          role="region"
          tabIndex={0}
        >
          {children}
        </div>
      </div>
    </Dialog>
  );
}

/** Moving focus never opens a page or starts a shell. Enter and Space activate it. */
export function navigateSections(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next: Record<string, number> = {
    Home: 0,
    End: buttons.length - 1,
    ArrowUp: index - 1,
    ArrowLeft: index - 1,
    ArrowDown: index + 1,
    ArrowRight: index + 1,
  };
  const to = next[event.key];
  if (to === undefined) return;
  event.preventDefault();
  buttons[(to + buttons.length) % buttons.length]?.focus();
}

/** Page rail for a sectioned dialog. Arrow keys move between choices
 * without changing a form. Activating from the keyboard enters the chosen page. */
function SectionNav<T extends string>({
  entries, current, regionId, filtered = false, onSelect,
}: Navigation<T> & { regionId: string }) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current, filtered]);
  return (
    <div
      className="section-nav"
      ref={list}
      onKeyDown={navigateSections}
    >
      {filtered && <div className="section-nav-label">Matching sections</div>}
      {entries.map(({ id, label, icon: Icon, group }, index) => (
        <div className="section-destination" key={id}>
          {!filtered && group && entries[index - 1]?.group !== group && <div className="section-nav-label">{group}</div>}
          <ItemButton
            aria-controls={regionId}
            aria-current={id === current ? "page" : undefined}
            className="section-link"
            data-search-match={filtered || undefined}
            kind="row"
            onClick={(event) => {
              onSelect(id);
              if (event.detail === 0) requestAnimationFrame(() => document.getElementById(regionId)?.focus());
            }}
          >
            <Icon aria-hidden="true" size={16} />
            <span>{label}</span>
          </ItemButton>
        </div>
      ))}
    </div>
  );
}
