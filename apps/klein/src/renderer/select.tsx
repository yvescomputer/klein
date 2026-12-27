import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "./icons/index.js";
import { ItemButton } from "./controls.js";
import { useLiveUiShield } from "./live-ui-shield.js";

export interface SelectOption<T> {
  value: T;
  label: string;
}

/**
 * Stands in for <select>, whose popup is drawn by the OS and ignores the
 * theme. The list is portalled so dialogs with transforms can't clip it: into
 * the overlay a dialog sits in (or the welcome), so it stacks above it, else the body.
 */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  className,
  shield = false,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  /**
   * A choice that raises what agents may do (a permission mode): while the list
   * is open, custom UI stands aside, so its labels are Klein's own.
   */
  shield?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  useLiveUiShield(shield && open);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<{ left: number; top: number; minWidth: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const measured = useRef<DOMRect | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const typed = useRef({ text: "", at: 0 });
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  const show = () => {
    if (options.length === 0) return;
    typed.current.text = "";
    setActive(selectedIndex);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const pick = (index: number) => {
    const option = options[index];
    close();
    if (option !== undefined && option.value !== value) onChange(option.value);
  };

  // Drop below the trigger, or flip above it when the window runs out. The
  // shield (taken above, first) has already cleared custom CSS; once App has
  // also taken custom banners and widgets away, the next frame measures again.
  useLayoutEffect(() => {
    if (!open) {
      measured.current = null;
      setPosition(null);
      return undefined;
    }
    if (options.length === 0) {
      setOpen(false);
      return undefined;
    }
    if (active >= options.length) setActive(selectedIndex);
    const measure = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      const popup = list.current;
      if (!anchor || !popup) return;
      measured.current = anchor;
      const height = popup.offsetHeight;
      const below = anchor.bottom + 4;
      const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - 4 - height) : below;
      const minWidth = Math.min(anchor.width, window.innerWidth - 16);
      const width = Math.max(popup.offsetWidth, minWidth);
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
      setPosition({ left, top, minWidth });
    };
    measure();
    if (!shield) return undefined;
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [open, shield, options, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      const target = event.target as Node;
      if (!list.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    const onBlur = () => close(false);
    // Focus may scroll the trigger into view just before Enter opens the
    // list. Its delayed scroll event should only dismiss a list that moved.
    const onScroll = (event: Event) => {
      const scrolled = event.target;
      const before = measured.current;
      if (!before || !trigger.current || !(scrolled instanceof Node) || !scrolled.contains(trigger.current)) return;
      const now = trigger.current.getBoundingClientRect();
      if (before.left !== now.left || before.top !== now.top) close(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  /** Typing a label's first letters jumps to it, as in a native select. */
  const typeAhead = (key: string): boolean => {
    const now = Date.now();
    const before = now - typed.current.at < 600 ? typed.current.text : "";
    // A space opens or picks, unless it falls inside typed text.
    if (key.length !== 1 || (key === " " && before === "")) return false;
    const text = before + key.toLowerCase();
    typed.current = { text, at: now };
    const from = open ? active : selectedIndex;
    // A repeated letter steps through the options that start with it.
    const repeat = [...text].every((char) => char === text[0]);
    const order = options.map((_option, index) => (from + index + (repeat ? 1 : 0)) % options.length);
    const match = order.find((index) =>
      options[index]?.label.toLowerCase().startsWith(repeat ? text[0]! : text),
    );
    if (match === undefined) return true;
    if (open) setActive(match);
    // A shielded choice never changes from the closed trigger, which custom CSS
    // may still be dressing: typing opens the unstyled list on the match instead.
    else if (shield) {
      setOpen(true);
      setActive(match);
    } else if (options[match]?.value !== value) onChange(options[match]!.value);
    return true;
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const last = options.length - 1;
    if (!event.ctrlKey && !event.metaKey && !event.altKey && typeAhead(event.key)) {
      event.preventDefault();
      return;
    }
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    const moves: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: last,
    };
    if (event.key in moves) {
      event.preventDefault();
      setActive(moves[event.key] ?? active);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      pick(active);
    } else if (event.key === "Escape") {
      // Close just the list, not the dialog it sits in.
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      close();
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  return (
    <>
      <ItemButton
        kind="trigger"
        aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined}
        aria-controls={open ? listId : undefined}
        aria-describedby={ariaDescribedBy}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={`field select${className === undefined ? "" : ` ${className}`}`}
        data-open={open ? "true" : "false"}
        disabled={options.length === 0}
        ref={trigger}
        role="combobox"
        onClick={() => (open ? close() : show())}
        onKeyDown={onKeyDown}
      >
        <span className="select-value">{options[selectedIndex]?.label}</span>
        <ChevronDown className="select-chevron" size={14} />
      </ItemButton>
      {open &&
        createPortal(
          <div
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className="menu select-menu"
            id={listId}
            ref={list}
            role="listbox"
            style={position ?? { left: -9999, top: 0 }}
            onKeyDown={onKeyDown}
          >
            {options.map((option, index) => {
              const selected = index === selectedIndex;
              return (
                <ItemButton
                  kind="row"
                  aria-selected={selected}
                  className="picker-row"
                  data-active={index === active ? "true" : "false"}
                  data-index={index}
                  id={`${listId}-${index}`}
                  key={String(option.value)}
                  role="option"
                  tabIndex={-1}
                  onClick={() => pick(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerMove={() => setActive(index)}
                >
                  <span className="picker-row-label">{option.label}</span>
                  <Check className="picker-check" data-on={selected ? "true" : "false"} size={14} />
                </ItemButton>
              );
            })}
          </div>,
          trigger.current?.closest(".overlay, .onb") ?? document.body,
        )}
    </>
  );
}
