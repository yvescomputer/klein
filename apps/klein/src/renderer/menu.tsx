import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Ellipsis } from "./icons/index.js";
import { createPortal } from "react-dom";
import { actionIcon } from "./menu-icons.js";
import { Facts } from "./facts.js";
import { Button, IconButton, ItemButton, TextField } from "./controls.js";
import { Dialog } from "./dialog.js";
import { useLiveUiShield } from "./live-ui-shield.js";

/** Single-field modal, since Electron renderers have no window.prompt(). */
export function InputDialog({
  title,
  initial,
  confirmLabel,
  allowUnchanged = false,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: string;
  confirmLabel: string;
  /** A suggested name can be saved as it is. A rename still has to change. */
  allowUnchanged?: boolean;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const titleId = useId();
  const input = useRef<HTMLInputElement>(null);
  const trimmed = value.trim();
  const canSubmit = trimmed !== "" && (allowUnchanged || trimmed !== initial.trim());
  const submit = () => {
    if (!canSubmit) return;
    onClose();
    onSubmit(trimmed);
  };
  // Start with the old name selected, so typing replaces it.
  useLayoutEffect(() => input.current?.select(), []);
  return (
    <Dialog aria-labelledby={titleId} className="dialog-compact" onClose={onClose}>
      <div className="dialog-title" id={titleId}>
        {title}
      </div>
      <TextField
        aria-label={title}
        autoFocus
        ref={input}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          // Enter that picks an input method's candidate isn't a submit.
          if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
        }}
      />
      <div className="dialog-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          disabled={!canSubmit}
          onClick={submit}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

export interface MenuItem {
  label: string;
  danger?: boolean;
  /** Set off from the items above by a rule, as destructive items are. */
  divided?: boolean;
  disabled?: boolean;
  /** A second, muted line; says why a disabled item can't be used. */
  hint?: string;
  /** Drawn in place of the picture, label and hint, for a row that shows more than words. */
  content?: React.ReactNode;
  /** What a screen reader says, when `content` needs more than its text. */
  name?: string;
  /** A choice that is on or off, ticked when on; `radio` for one of a set. */
  checked?: boolean;
  radio?: boolean;
  onSelect: () => void;
}

/** A rule between groups of items, so a destructive item stands apart from its neighbours. */
export const MENU_SEPARATOR = { separator: true } as const;

/** A small label over the items that follow it. */
export interface MenuHeading {
  heading: string;
}

export type MenuEntry = MenuItem | MenuHeading | typeof MENU_SEPARATOR;

export interface MenuSwatch {
  color: string;
  selected: boolean;
  onSelect: () => void;
}

/** The menu's enabled items, in order, for the arrow keys. */
function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return [
    ...(menu?.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)',
    ) ?? []),
  ];
}

/** Moves focus to the row under a moving pointer, so a menu never lights up two rows at once. */
export function followPointer(event: React.PointerEvent<HTMLElement>): void {
  // Rows that scroll under a resting pointer mustn't take the keyboard's place.
  if (event.movementX === 0 && event.movementY === 0) return;
  const row = (event.target as Element).closest<HTMLElement>("button:not(:disabled)");
  if (row === null || row === document.activeElement || !event.currentTarget.contains(row)) return;
  // Typing stays in a menu's own filter field.
  if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) return;
  row.focus({ preventScroll: true });
}

/** An overflow menu for a page strip or a single list item. */
export function MenuButton({ label, items, page, split = false, disabled, shortcut }: {
  label: string;
  items: MenuEntry[];
  page?: { title: string; current: boolean };
  /** The second half of a primary button: other ways to do the same thing. */
  split?: boolean;
  disabled?: boolean | undefined;
  shortcut?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const trigger = {
    "aria-label": label,
    "aria-haspopup": "menu" as const,
    "aria-expanded": !!anchor,
    onClick(event: React.MouseEvent<HTMLButtonElement>) {
      setAnchor(anchor ? null : event.currentTarget);
    },
  };
  return <>
    {page ? (
      <ItemButton kind="trigger" className="page-link" {...trigger} aria-current={page.current ? "page" : undefined}>
        {page.title}<ChevronDown aria-hidden="true" size={14} />
      </ItemButton>
    ) : split ? (
      <Button {...trigger} aria-keyshortcuts={shortcut} className="split-more" disabled={disabled} size="sm" title={label} variant="primary">
        <ChevronDown aria-hidden="true" size={14} />
      </Button>
    ) : (
      <IconButton {...trigger}><Ellipsis size={16} /></IconButton>
    )}
    {anchor && createPortal(
      <ContextMenu anchor={anchor} keyboard items={items} onClose={() => setAnchor(null)} />,
      anchor.closest(".overlay") ?? document.body,
    )}
  </>;
}

/**
 * Flat context menu anchored at a click point, clamped to the window. Opened
 * from the keyboard, it takes focus on its first item, the arrows move along
 * the items, and Escape or a chosen item hands focus back to what opened it.
 */
export function ContextMenu({
  x = 0,
  y = 0,
  anchor,
  items,
  swatches,
  keyboard = false,
  className,
  name = "Actions",
  onClose,
}: ({ x: number; y: number; anchor?: never } | { anchor: HTMLButtonElement; x?: never; y?: never }) & {
  items: MenuEntry[];
  swatches?: MenuSwatch[];
  /** Opened with Shift+F10 or the menu key rather than a right click. */
  keyboard?: boolean;
  className?: string;
  /** The menu's name for screen readers. */
  name?: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  // Whatever had focus when the menu opened: a keyboard user goes back there.
  const opener = useRef<Element | null>(anchor ?? document.activeElement);
  const refocus = () => {
    const element = opener.current;
    if (keyboard && element instanceof HTMLElement && element.isConnected) element.focus();
  };

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Measure unscaled dimensions even during the opening animation.
    const place = () => {
      const box = anchor?.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = element;
      const left = box ? box.right - width : x;
      let top = box ? box.bottom + 4 : y;
      if (box && top + height > window.innerHeight - 8 && box.top > height + 12) top = box.top - height - 4;
      setPosition({
        left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - height - 8)),
      });
    };
    place();
    window.addEventListener("resize", place);
    if (anchor) document.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [x, y, anchor]);

  useLayoutEffect(() => {
    if (keyboard) {
      const entries = menuItems(ref.current);
      (entries.find((entry) => entry.classList.contains("menu-item")) ?? entries[0] ?? ref.current)?.focus();
    }
  }, [keyboard]);

  useEffect(() => {
    const dismiss = (event: Event) => {
      if (!ref.current?.contains(event.target as Node) && !anchor?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      refocus();
      onClose();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onClose);
    };
    // refocus reads only refs and the keyboard flag, fixed for the menu's life.
  }, [onClose, anchor]);

  // Labels start on one line: once one item has a picture, the others keep its room.
  const pictured = items.some((item) => "label" in item && actionIcon(item.label) !== undefined);
  const picture = (item: MenuItem) => {
    const Icon = actionIcon(item.label);
    return Icon ? <Icon className="menu-item-icon" size={16} /> : pictured && <span className="menu-item-icon" />;
  };

  return (
    <div
      aria-label={name}
      className={className === undefined ? "menu" : `menu ${className}`}
      ref={ref}
      role="menu"
      style={anchor ? { ...position, transformOrigin: "top right" } : position}
      tabIndex={-1}
      onPointerMove={followPointer}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Tab" || event.key === "Escape") {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
          }
          refocus();
          onClose();
          return;
        }
        const entries = menuItems(ref.current);
        const index = entries.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === "ArrowDown" || event.key === "ArrowRight"
            ? entries[(index + 1) % entries.length]
            : event.key === "ArrowUp" || event.key === "ArrowLeft"
              ? entries[index <= 0 ? entries.length - 1 : index - 1]
              : event.key === "Home"
                ? entries[0]
                : event.key === "End"
                  ? entries[entries.length - 1]
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        next.focus();
      }}
    >
      {swatches && (
        <div aria-label="Project color" className="menu-swatches" role="group">
          {swatches.map((swatch) => (
            <ItemButton
              kind="tile"
              aria-checked={swatch.selected}
              aria-label={swatch.color}
              className="menu-swatch"
              data-selected={swatch.selected ? "true" : "false"}
              key={swatch.color}
              role="menuitemradio"
              style={{ background: `var(--p-${swatch.color})` }}
              tabIndex={keyboard ? -1 : 0}
              onClick={() => {
                refocus();
                onClose();
                swatch.onSelect();
              }}
            />
          ))}
        </div>
      )}
      {items.map((item, index) =>
        "separator" in item ? (
          <div className="menu-separator" key={`separator-${index}`} role="separator" />
        ) : "heading" in item ? (
          <div className="menu-heading" key={`heading-${index}`} role="presentation">
            {item.heading}
          </div>
        ) : (
          <Fragment key={`${item.label}-${index}`}>
            {item.divided && index > 0 && <div className="menu-separator" role="separator" />}
            <ItemButton
              kind="row"
              {...(item.checked !== undefined ? { "aria-checked": item.checked } : {})}
              {...(item.name !== undefined ? { "aria-label": item.name } : {})}
              className="menu-item"
              data-danger={item.danger ? "true" : "false"}
              disabled={item.disabled ?? false}
              role={item.checked === undefined ? "menuitem" : item.radio ? "menuitemradio" : "menuitemcheckbox"}
              tabIndex={keyboard ? -1 : 0}
              onClick={() => {
                refocus();
                onClose();
                item.onSelect();
              }}
            >
              {item.content ?? <>{picture(item)}{item.label}</>}
              {item.hint !== undefined && <span className="menu-item-hint"><Facts text={item.hint} /></span>}
              {item.checked === true && <Check className="menu-item-check" size={14} />}
            </ItemButton>
          </Fragment>
        ),
      )}
    </div>
  );
}

/** How many entries of a dialog's list show before "and N more". */
const DIALOG_LIST_MAX = 8;

/**
 * Yes/no modal for actions that throw work away. With `acknowledge`, a
 * plain notice with a single button.
 */
export function ConfirmDialog({
  title,
  body,
  list,
  confirmLabel,
  danger = false,
  cancelDefault = danger,
  acknowledge = false,
  onConfirm,
  onClose,
}: {
  title: string;
  body: React.ReactNode;
  /** Files (or the like) the action touches, listed under the body. */
  list?: readonly string[];
  confirmLabel: string;
  danger?: boolean;
  /**
   * Focus Cancel, so Enter backs out of a prompt the user may not have meant
   * to raise. The default for a destructive confirm.
   */
  cancelDefault?: boolean;
  acknowledge?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  // Hands focus back (the composer, usually) however the dialog goes away.
  // Klein is asking: custom UI (its CSS, its surfaces) stands aside until it's answered.
  useLiveUiShield();
  const titleId = useId();
  const bodyId = useId();
  const shown = list?.slice(0, DIALOG_LIST_MAX) ?? [];
  const more = (list?.length ?? 0) - shown.length;
  return (
    <Dialog
      aria-describedby={bodyId}
      aria-labelledby={titleId}
      role="alertdialog"
      className="dialog-compact"
      onClose={onClose}
    >
      <div className="dialog-title" id={titleId}>
        {title}
      </div>
      <div className="dialog-body" id={bodyId}>
        {body}
      </div>
      {shown.length > 0 && (
        <ul className="dialog-list">
          {shown.map((entry) => (
            <li key={entry} title={entry}>
              {entry}
            </li>
          ))}
          {more > 0 && <li className="dialog-list-more">and {more} more</li>}
        </ul>
      )}
      <div className="dialog-actions">
        {!acknowledge && (
          <Button autoFocus={cancelDefault} onClick={onClose}>
            Cancel
          </Button>
        )}
        <Button
          variant={danger ? "danger" : "primary"}
          autoFocus={!cancelDefault}
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
