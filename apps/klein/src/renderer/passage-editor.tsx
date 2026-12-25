import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconButton, TextField } from "./controls.js";
import { Check, Trash2 } from "./icons/index.js";

/**
 * Opens from a passage's pill in the composer: all of the passage, and the
 * comment on it to write, change or clear. Clicking away keeps the comment, as
 * where it was first written; Escape leaves it as it was.
 */
export function PassageEditor({
  text,
  note,
  pill,
  onNote,
  onRemove,
  onClose,
}: {
  text: string;
  note: string;
  /** The pill, on screen. */
  pill: DOMRect;
  onNote: (note: string) => void;
  onRemove: () => void;
  /** `back` when typing goes on in the prompt, rather than where the user clicked. */
  onClose: (back: boolean) => void;
}) {
  const [value, setValue] = useState(note);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [left, setLeft] = useState(pill.left);

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    const width = form.current?.offsetWidth ?? 0;
    setLeft(Math.max(8, Math.min(pill.left + pill.width / 2 - width / 2, window.innerWidth - width - 8)));
  }, [pill]);

  const leave = useRef<() => void>(() => undefined);
  leave.current = () => {
    onNote(value);
    onClose(false);
  };
  useLayoutEffect(() => {
    const away = (event: Event) => {
      if (event.target instanceof Node && form.current?.contains(event.target)) return;
      leave.current();
    };
    const moved = () => leave.current();
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", moved);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", moved);
    };
  }, []);

  return createPortal(
    <form
      aria-label="Comment on a passage"
      className="passage-editor"
      onKeyDown={(event) => {
        // Its keys are its own, not the prompt's or the app's.
        event.stopPropagation();
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onClose(true);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        onNote(value);
        onClose(true);
      }}
      ref={form}
      role="dialog"
      style={{ bottom: window.innerHeight - pill.top + 8, left }}
    >
      <div className="passage-editor-text">{text}</div>
      <div className="passage-editor-line">
        <TextField
          inline
          aria-label="Your comment"
          onChange={(event) => setValue(event.target.value)}
          placeholder="Add a comment…"
          ref={input}
          value={value}
        />
        <IconButton aria-label="Remove passage" onClick={onRemove} size="sm" title="Remove passage">
          <Trash2 size={14} />
        </IconButton>
        <IconButton aria-label="Save comment" size="sm" title="Save comment (Enter)" type="submit">
          <Check size={14} />
        </IconButton>
      </div>
    </form>,
    document.body,
  );
}
