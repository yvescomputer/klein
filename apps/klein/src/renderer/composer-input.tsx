import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { ClipboardEventHandler, KeyboardEvent, ReactNode, RefObject, TextareaHTMLAttributes } from "react";
import type { Compartment } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { MentionRange } from "../shared/mentions.js";
import { isPassage, outsidePassages, passageRemains, type PassageRange } from "../shared/passages.js";
import { TextArea } from "./controls.js";
import { MentionChip } from "./mention-chip.js";
import { inHiddenPane } from "./parked-pane.js";
import { loadVimEngine, vimEngineNow, type VimEngine } from "./vim-engine.js";

/** The composer uses the same focus and selection API for either editor. */
export interface ComposerInputHandle {
  focus(): void;
  /** An explicit writing action, as distinct from returning focus after a menu. */
  focusForTyping(position?: "end" | "cursor"): void;
  setSelectionRange(start: number, end: number): void;
  /** Replaces text as an edit of the user's: undo takes it back. */
  replaceRange(start: number, end: number, text: string): void;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

interface Props extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "onSelect" | "onKeyDown" | "onPaste"> {
  value: string;
  completion?: string;
  onDismissCompletion?: () => void;
  /** `@mentions` and quoted passages in the text, drawn as chips. */
  mentions?: readonly MentionRange[];
  /** A quoted passage was clicked: where it starts in the text, and its pill on screen. */
  onOpenPassage?: (start: number, pill: DOMRect) => void;
  vimMode: boolean;
  onValueChange: (value: string, caret: number) => void;
  onCaretChange: (caret: number) => void;
  onInsertModeChange: (insert: boolean) => void;
  /** "Normal", "Insert", "Visual"…, for the label in the composer's bottom row. */
  onVimModeChange?: (mode: string | undefined) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onStash?: () => void;
  onPaste: ClipboardEventHandler<HTMLElement>;
}

/**
 * Says which edges of a scrolled prompt have text out of sight, so the card
 * can fade it out there instead of cutting lines off at its border.
 */
function markOverflow(scroller: HTMLElement): void {
  const top = scroller.scrollTop > 1;
  const bottom = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
  scroller.dataset["overflow"] = top && bottom ? "both" : top ? "top" : bottom ? "bottom" : "none";
}

const NO_MENTIONS: readonly MentionRange[] = [];

const passagesOf = (mentions: readonly MentionRange[]) =>
  mentions.filter((range): range is PassageRange => isPassage(range.reference));

/** The text with each mention a chip. The same characters throughout, so it lays out as the field does. */
export function mentionedText(text: string, mentions: readonly MentionRange[]): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { start, end, reference } of mentions) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<MentionChip key={start} reference={reference} text={text.slice(start, end)} />);
    at = end;
  }
  parts.push(text.slice(at));
  return parts;
}

/**
 * The chips lie behind the field, so the field says when one is under the pointer
 * and when it is pressed. A press belongs to the chip: the caret stays where it was.
 */
function chipPointer(
  mirror: RefObject<HTMLElement>,
  mentions: readonly MentionRange[],
  openPassage: Props["onOpenPassage"],
): Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, "onPointerMove" | "onPointerLeave" | "onPointerUp" | "onMouseDown" | "onClick"> {
  const chips = () => [...(mirror.current?.querySelectorAll<HTMLElement>(".mention") ?? [])];
  const under = ({ clientX: x, clientY: y }: { clientX: number; clientY: number }) => chips().find((chip) =>
    [...chip.getClientRects()].some((rect) => x >= rect.left && x <= rect.right && y >= rect.top - 1 && y <= rect.bottom + 1));
  const mark = (field: HTMLElement, chip: HTMLElement | undefined, state = "over") => {
    for (const other of chips()) if (other !== chip) delete other.dataset["pointer"];
    if (chip !== undefined) chip.dataset["pointer"] = state;
    field.style.cursor = chip !== undefined ? "pointer" : "";
  };
  return {
    onPointerMove: (event) => mark(event.currentTarget, under(event), event.buttons === 1 ? "down" : "over"),
    onPointerLeave: (event) => mark(event.currentTarget, undefined),
    onPointerUp: (event) => mark(event.currentTarget, under(event)),
    onMouseDown: (event) => {
      const chip = event.button === 0 ? under(event) : undefined;
      if (chip === undefined) return;
      event.preventDefault();
      mark(event.currentTarget, chip, "down");
    },
    onClick: (event) => {
      const chip = under(event);
      const range = chip === undefined ? undefined : mentions[chips().indexOf(chip)];
      if (range !== undefined && isPassage(range.reference)) openPassage?.(range.start, chip!.getBoundingClientRect());
    },
  };
}

/**
 * A window resize makes every editor measure itself, the ones in hidden chats
 * too. Reading styles inside a pane under content-visibility: hidden can hit a
 * CHECK in Chromium's style update and take the whole page down, so a hidden
 * editor waits and measures once its chat is shown.
 */
function pauseWhileHidden(view: { dom: HTMLElement }): () => void {
  const pane = view.dom.closest<HTMLElement>("[data-active]");
  if (!pane) return () => undefined;
  // CodeMirror's one entry point for measuring; its queue survives a skipped call.
  const editor = view as unknown as { measure(flush?: boolean): void };
  const measure = editor.measure.bind(view);
  let owed = false;
  editor.measure = (flush) => {
    if (pane.dataset["active"] === "false") owed = true;
    else {
      owed = false;
      measure(flush);
    }
  };
  const shown = new MutationObserver(() => {
    if (owed) editor.measure();
  });
  shown.observe(pane, { attributeFilter: ["data-active"] });
  return () => shown.disconnect();
}

export const ComposerInput = forwardRef<ComposerInputHandle, Props>(function ComposerInput(props, ref) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const mentions = props.mentions ?? NO_MENTIONS;
  const editor = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const selection = useRef({ anchor: props.value.length, head: props.value.length });
  // Created with the editor: CodeMirror may still be loading (vim-engine.ts).
  const options = useRef<Compartment | null>(null);
  const undoHistory = useRef<Compartment | null>(null);
  const replacing = useRef(false);
  // Bumped once CodeMirror arrives, so Vim mode builds its editor.
  const [engineReady, setEngineReady] = useState(0);
  const [composing, setComposing] = useState(false);
  const suffix = composing ? "" : props.completion ?? "";
  const description = suffix ? `Press Tab to complete: ${props.value}${suffix}` : undefined;

  function stash(event: KeyboardEvent<HTMLElement>): boolean {
    if (!props.onStash || event.nativeEvent.isComposing || event.shiftKey || event.altKey
      || event.ctrlKey === event.metaKey) return false;
    // Use the physical key only for layouts that don't type a Latin letter.
    const physicalS = event.code === "KeyS" && !/^[a-z]$/i.test(event.key);
    if (event.key.toLowerCase() !== "s" && !physicalS) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !props.disabled && !props.readOnly) props.onStash();
    return true;
  }

  function accept(event: KeyboardEvent<HTMLElement>): boolean {
    if (!suffix || event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey
      || event.nativeEvent.isComposing || props.readOnly || props.disabled) return false;
    const view = editor.current;
    const input = textarea.current;
    const end = props.value.length;
    if (view) {
      const { main } = view.state.selection;
      if (!main.empty || main.head !== end || view.composing) return false;
      view.dispatch({
        changes: { from: end, insert: suffix },
        selection: { anchor: end + suffix.length },
        scrollIntoView: true,
        userEvent: "input.complete",
      });
    } else {
      if (!input || input.selectionStart !== end || input.selectionEnd !== end) return false;
      // Chromium's native edit keeps Tab undoable in the textarea.
      if (document.activeElement !== input || !document.execCommand?.("insertText", false, suffix)) {
        selection.current = { anchor: end + suffix.length, head: end + suffix.length };
        props.onValueChange(props.value + suffix, end + suffix.length);
      }
    }
    event.preventDefault();
    props.onDismissCompletion?.();
    return true;
  }

  useImperativeHandle(ref, () => ({
    focus() { editor.current ? editor.current.focus() : textarea.current?.focus(); },
    focusForTyping(position = "cursor") {
      const view = editor.current;
      const engine = vimEngineNow();
      if (!view || !engine) {
        textarea.current?.focus();
        return;
      }
      view.focus();
      const cm = engine.getCM(view)!;
      if (!cm.state.vim?.insertMode || cm.state.overwrite) {
        // Cancel any pending operator, count or visual selection before entering Insert.
        engine.Vim.handleKey(cm, "<Esc>", "user");
        engine.Vim.handleKey(cm, "i", "user");
      }
      if (position === "end") view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
    },
    setSelectionRange(start, end) {
      selection.current = { anchor: start, head: end };
      const view = editor.current;
      if (view) {
        const length = view.state.doc.length;
        view.dispatch({ selection: { anchor: Math.min(start, length), head: Math.min(end, length) }, scrollIntoView: true });
      } else textarea.current?.setSelectionRange(start, end);
    },
    replaceRange(start, end, text) {
      const view = editor.current;
      if (view) {
        view.dispatch({
          changes: { from: start, to: end, insert: text },
          selection: { anchor: start + text.length },
          scrollIntoView: true,
          userEvent: text ? "input" : "delete",
        });
        return;
      }
      const input = textarea.current;
      if (!input) return;
      input.setSelectionRange(start, end);
      // Chromium's native edit stays in the textarea's undo history.
      if (document.activeElement === input && document.execCommand?.(text ? "insertText" : "delete", false, text)) return;
      const next = latest.current.value.slice(0, start) + text + latest.current.value.slice(end);
      selection.current = { anchor: start + text.length, head: start + text.length };
      latest.current.onValueChange(next, start + text.length);
    },
    get selectionStart() { return editor.current?.state.selection.main.from ?? textarea.current?.selectionStart ?? 0; },
    get selectionEnd() { return editor.current?.state.selection.main.to ?? textarea.current?.selectionEnd ?? 0; },
    get scrollHeight() { return (editor.current?.scrollDOM ?? textarea.current)?.scrollHeight ?? 0; },
    get clientHeight() { return (editor.current?.scrollDOM ?? textarea.current)?.clientHeight ?? 0; },
  }), []);

  const configuration = (engine: VimEngine) => {
    const { EditorState, EditorView, placeholder } = engine;
    const current = latest.current;
    const attributes: Record<string, string> = { "aria-label": current["aria-label"] ?? "Message", "aria-multiline": "true", "aria-autocomplete": "list", spellcheck: "false" };
    for (const name of ["aria-activedescendant", "aria-controls", "aria-busy"] as const) {
      const value = current[name];
      if (value !== undefined) attributes[name] = String(value);
    }
    attributes["aria-disabled"] = String(!!current.disabled);
    attributes["aria-readonly"] = String(!!current.readOnly);
    if (description) {
      attributes["aria-description"] = description;
      attributes["aria-autocomplete"] = "both";
    }
    return [
      EditorState.readOnly.of(!!current.disabled || !!current.readOnly),
      EditorView.editable.of(!current.disabled && !current.readOnly),
      EditorView.contentAttributes.of(attributes),
      suffix ? engine.completion(suffix) : placeholder(current.placeholder ?? ""),
      engine.mentions(
        (current.mentions ?? NO_MENTIONS).filter((range) => range.end <= current.value.length),
        (start, pill) => latest.current.onOpenPassage?.(start, pill),
      ),
    ];
  };

  useLayoutEffect(() => {
    if (!props.vimMode || !host.current) {
      textarea.current?.setSelectionRange(selection.current.anchor, selection.current.head);
      props.onInsertModeChange(true);
      props.onVimModeChange?.(undefined);
      return () => {
        const input = textarea.current;
        if (input) selection.current = { anchor: input.selectionStart, head: input.selectionEnd };
      };
    }
    const engine = vimEngineNow();
    if (engine === undefined) {
      let current = true;
      void loadVimEngine().then(
        () => {
          if (current) setEngineReady((value) => value + 1);
        },
        () => undefined,
      );
      return () => {
        current = false;
      };
    }
    const { Compartment, EditorState, EditorView, drawSelection, keymap, defaultKeymap, history, historyKeymap, getCM, vim } = engine;
    options.current ??= new Compartment();
    undoHistory.current ??= new Compartment();
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: latest.current.value,
        selection: selection.current,
        extensions: [
          // The mode is named in the composer's bottom row; the panel is left for : and / input.
          vim({ status: false }),
          drawSelection({ cursorBlinkRate: 0 }),
          undoHistory.current.of(history()),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          // The composer attaches dropped files; CodeMirror would type their contents out as well.
          EditorView.domEventHandlers({ drop: (event) => event.dataTransfer?.types.includes("Files") === true }),
          EditorState.changeFilter.of(() => !latest.current.disabled && !latest.current.readOnly),
          options.current.of(configuration(engine)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !replacing.current) latest.current.onValueChange(update.state.doc.toString(), update.state.selection.main.head);
            if (update.selectionSet) latest.current.onCaretChange(update.state.selection.main.head);
          }),
        ],
      }),
    });
    const stopPausing = pauseWhileHidden(view);
    editor.current = view;
    const scroller = view.scrollDOM;
    const mark = () => markOverflow(scroller);
    scroller.addEventListener("scroll", mark, { passive: true });
    let width = scroller.clientWidth;
    const scrollerSize = new ResizeObserver(() => {
      if (inHiddenPane(scroller)) return;
      mark();
      // Rewrapping a long draft can move the insertion point below the
      // viewport without a selection change. Leave manual scrolling alone.
      if (width === scroller.clientWidth) return;
      width = scroller.clientWidth;
      if (view.hasFocus && width > 0) {
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
      }
    });
    scrollerSize.observe(scroller);
    scrollerSize.observe(view.contentDOM);
    const cm = getCM(view)!;
    const modeChanged = (change?: { mode?: string }) => {
      const mode = change?.mode ?? (cm.state.vim?.insertMode ? "insert" : "normal");
      latest.current.onInsertModeChange(!!cm.state.vim?.insertMode);
      latest.current.onVimModeChange?.(mode.charAt(0).toUpperCase() + mode.slice(1));
    };
    cm.on("vim-mode-change", modeChanged);
    modeChanged();
    return () => {
      selection.current = { anchor: view.state.selection.main.anchor, head: view.state.selection.main.head };
      cm.off("vim-mode-change", modeChanged);
      scroller.removeEventListener("scroll", mark);
      scrollerSize.disconnect();
      stopPausing();
      view.destroy();
      editor.current = null;
    };
  }, [props.vimMode, engineReady]);

  useLayoutEffect(() => {
    const view = editor.current;
    const engine = vimEngineNow();
    if (!view || engine === undefined || options.current === null || undoHistory.current === null) return;
    const { Transaction, history } = engine;
    if (view.state.doc.toString() !== props.value) {
      // Prefills, history recall and clearing a sent draft aren't undoable Vim edits.
      replacing.current = true;
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: props.value }, annotations: Transaction.addToHistory.of(false), filter: false });
      } finally {
        replacing.current = false;
      }
      if (props.value === "") {
        view.dispatch({ effects: undoHistory.current.reconfigure([]) });
        view.dispatch({ effects: undoHistory.current.reconfigure(history()) });
      }
    }
    view.dispatch({ effects: options.current.reconfigure(configuration(engine)) });
  }, [props.value, props.disabled, props.readOnly, props.placeholder, props["aria-activedescendant"], props["aria-controls"], props["aria-busy"], props.vimMode, engineReady, suffix, mentions]);

  // The mirror wraps and scrolls exactly as the textarea does, its scrollbar included.
  const alignMirror = () => {
    const input = textarea.current;
    const copy = mirror.current;
    if (!input || !copy) return;
    copy.style.paddingRight = `${4 + input.offsetWidth - input.clientWidth}px`;
    copy.scrollTop = input.scrollTop;
    copy.dataset["overflow"] = input.dataset["overflow"] ?? "none";
  };

  // The textarea keeps its existing auto-height behavior; CodeMirror measures itself.
  useLayoutEffect(() => {
    const input = textarea.current;
    if (!input) return;
    const fit = () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(Math.ceil(input.scrollHeight), 240)}px`;
      markOverflow(input);
      alignMirror();
    };
    fit();
    let width = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      if (inHiddenPane(input)) return;
      const next = input.getBoundingClientRect().width;
      if (next !== width) { width = next; fit(); }
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [props.value, props.vimMode, mentions.length > 0]);

  const compositionEvents = {
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
  };
  if (props.vimMode) {
    return <div className="composer-vim" ref={host} {...compositionEvents} onPasteCapture={(event) => {
      if (editor.current?.contentDOM.contains(event.target as Node)) props.onPaste(event);
    }} onKeyDownCapture={(event) => {
      const view = editor.current;
      const engine = vimEngineNow();
      // Vim's search and : command fields handle their own keys and pastes.
      if (!view || engine === undefined || !view.contentDOM.contains(event.target as Node)) return;
      const { getCM, Vim, insertNewline } = engine;
      if (stash(event) || props.disabled || props.readOnly || event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        if (suffix) props.onDismissCompletion?.();
        event.preventDefault();
        event.stopPropagation();
        Vim.handleKey(getCM(view)!, "<Esc>", "user");
        return;
      }
      if (event.key === "Enter" && event.shiftKey && getCM(view)?.state.vim?.insertMode) {
        event.preventDefault();
        event.stopPropagation();
        insertNewline(view);
        return;
      }
      if (getCM(view)?.state.vim?.insertMode) {
        if (!accept(event)) props.onKeyDown(event);
      } else if (event.key === "Enter" && !event.shiftKey) props.onKeyDown(event);
      if (event.defaultPrevented) event.stopPropagation();
    }} />;
  }
  const {
    vimMode: _vimMode, completion: _completion, mentions: _mentions, onOpenPassage, onDismissCompletion, onValueChange, onCaretChange,
    onInsertModeChange: _onInsertModeChange, onVimModeChange: _onVimModeChange, onStash: _onStash, ...textareaProps
  } = props;
  return (
    <>
      {suffix && (
        <div className="composer-completion" aria-hidden="true">
          <span>{props.value}</span><wbr />{suffix}<kbd>Tab</kbd>
        </div>
      )}
      {mentions.length > 0 && (
        // Behind the field, whose own text goes clear: what's typed, with the mentions as chips.
        <div className="composer-mirror" aria-hidden="true" ref={mirror}>
          {mentionedText(props.value, mentions)}
          {"\u200b"}
        </div>
      )}
      <TextArea
        inline
        {...textareaProps}
        {...compositionEvents}
        data-mirrored={mentions.length > 0 ? "true" : undefined}
        ref={textarea}
        aria-description={description}
        aria-autocomplete={suffix ? "both" : props["aria-autocomplete"]}
        placeholder={suffix ? "" : props.placeholder}
        onKeyDown={(event) => {
          if (stash(event) || accept(event)) return;
          if (suffix && event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onDismissCompletion?.();
            return;
          }
          props.onKeyDown(event);
        }}
        onChange={(event) => {
          const input = event.target;
          const after = input.value;
          selection.current = { anchor: input.selectionStart, head: input.selectionEnd };
          onValueChange(after, input.selectionStart);
          // An edit that cut into a passage (deleting back a word, say) takes the rest of it.
          const rest = composing ? undefined : passageRemains(props.value, after, passagesOf(mentions));
          if (rest !== undefined) queueMicrotask(() => {
            if (input.value !== after) return;
            input.setSelectionRange(rest.start, rest.end);
            document.execCommand?.("delete");
          });
        }}
        {...chipPointer(mirror, mentions, onOpenPassage)}
        onScroll={(event) => {
          markOverflow(event.currentTarget);
          alignMirror();
        }}
        onSelect={(event) => {
          const input = event.currentTarget;
          const { anchor: start, head: end } = selection.current;
          const outside = composing ? undefined
            : outsidePassages(passagesOf(mentions), { start, end }, { start: input.selectionStart, end: input.selectionEnd });
          if (outside !== undefined) input.setSelectionRange(outside.start, outside.end, input.selectionDirection);
          selection.current = { anchor: input.selectionStart, head: input.selectionEnd };
          onCaretChange(input.selectionStart);
        }}
      />
    </>
  );
});
