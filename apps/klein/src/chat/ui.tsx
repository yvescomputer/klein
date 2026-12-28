import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Box, Static, Text, useStdout } from "ink";
import type { ModelInfo, PermissionMode, PermissionRequest, ProviderStatus, ReasoningEffort } from "@klein-kit/core";
import { PROVIDER_IDS } from "@klein-kit/core";
import type { CustomCommand, FileMatch } from "../shared/ipc.js";
import { MODE_OPTIONS, modeDetail, modeLabel, modeOptions, parseChatMode } from "../shared/chat-modes.js";
import { PROVIDER_LABELS } from "../shared/ipc.js";
import { expandCommand, findCustomCommand } from "../shared/composer-tokens.js";
import { shortPath } from "../renderer/workgroups.js";
import type { PathBase } from "../renderer/workgroups.js";
import { isEffort, isProvider } from "./args.js";
import { BUILTINS, commandSuggestions, fileSuggestions, tokenAt, valueSuggestions } from "./completions.js";
import type { Suggestion, ValueCommand, ValueOption } from "./completions.js";
import type { ChatController, ChatSettings, LiveState } from "./controller.js";
import * as edit from "./editor.js";
import type { EditorState } from "./editor.js";
import { contextText, diffLines, drawEntry, formatElapsed, outputTail, shortHome, SHORTCUTS, toolWords } from "./entries.js";
import { recall } from "./history.js";
import type { PromptHistory, Recall } from "./history.js";
import { renderMarkdown } from "./markdown.js";
import { approvalChoices, approvalTitle, nextMode, questionChoices, typedOnly, typedProblem } from "./panels.js";
import { pad, truncate, visibleWidth, wrap } from "./style.js";
import type { Style } from "./style.js";

export interface Key {
  sequence?: string;
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

export interface ChatUiProps {
  controller: ChatController;
  style: Style;
  base: PathBase;
  history: PromptHistory;
  /** The folder as the banner and footer say it. */
  where: string;
  branch: () => Promise<string | undefined>;
  findFiles?: (query: string) => Promise<FileMatch[]>;
  findCommands?: () => Promise<CustomCommand[]>;
  /** Register for keypresses; returns how to stop. */
  onKeys: (listener: (text: string | undefined, key: Key) => void) => () => void;
  clearScreen: () => void;
  quit: (code?: number) => void;
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const DOUBLE_PRESS_MS = 1_200;
const MENU_ROWS = 8;
const EFFORTS: readonly ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

type Panel =
  | { kind: "picker"; title: string; options: ValueOption[]; index: number; command: ValueCommand }
  | { kind: "help" };

interface AnswerUi {
  requestId: string;
  index: number;
  /** Typing what to tell the agent instead of a Yes. */
  reason?: EditorState | undefined;
  question: number;
  picked: string[];
  answers: Record<string, string[]>;
  /** Typing an answer of one's own. */
  typing?: EditorState | undefined;
  error?: string | undefined;
}

interface UiState {
  editor: EditorState;
  recall: Recall;
  menuIndex: number;
  /** Esc closed the menu; it stays closed until the text changes. */
  menuClosedFor?: string | undefined;
  hint?: string | undefined;
  armed?: { key: "esc" | "ctrl-c"; at: number } | undefined;
  pasting?: string | undefined;
  panel?: Panel | undefined;
  answer?: AnswerUi | undefined;
}

const INITIAL: UiState = { editor: edit.EMPTY, recall: { index: 0, draft: "" }, menuIndex: 0 };

const PRINTABLE = /^[^\x00-\x08\x0a-\x1f\x7f]+$/;

/**
 * The terminal's width, and a key that changes when it does. A resized
 * terminal rewraps what's on it, which Ink can't erase cleanly; so the
 * screen is cleared and the transcript printed again at the new width.
 */
function useColumns(clearScreen: () => void): { columns: number; generation: number } {
  const { stdout } = useStdout();
  const [state, setState] = useState({ columns: stdout.columns || 80, generation: 0 });
  useEffect(() => {
    let timer: NodeJS.Timeout | undefined;
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        clearScreen();
        setState((previous) => ({ columns: stdout.columns || 80, generation: previous.generation + 1 }));
      }, 80);
    };
    stdout.on("resize", update);
    return () => {
      clearTimeout(timer);
      stdout.off("resize", update);
    };
  }, [stdout]);
  return state;
}

function useRows(): number {
  const { stdout } = useStdout();
  return stdout.rows || 24;
}

/** The box's text with the caret drawn in it. */
function withCaret(state: EditorState, style: Style, mask = false): string[] {
  const text = mask ? state.text.replace(/[^\n]/g, "•") : state.text;
  const before = text.slice(0, state.cursor);
  const at = text.slice(state.cursor, state.cursor + 1);
  const after = text.slice(state.cursor + 1);
  const caret = at === "" || at === "\n" ? style.inverse(" ") + at : style.inverse(at);
  return (before + caret + after).split("\n");
}

function modeMark(mode: PermissionMode, label: string, style: Style): string {
  switch (mode) {
    case "accept-edits":
      return style.green(`⏵ ${label}`);
    case "full-auto":
      return style.yellow(`⏵⏵ ${label}`);
    case "read-only":
      return style.blue(`◇ ${label}`);
    default:
      return style.gray(`◆ ${label}`);
  }
}

export function ChatUi(props: ChatUiProps) {
  const { controller, style, base, history } = props;
  const snapshot = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.snapshot(),
  );
  const { entries, live } = snapshot;
  const { columns, generation } = useColumns(props.clearScreen);
  const rows = useRows();
  const width = Math.max(30, columns - 1);

  const [ui, setUi] = useState<UiState>(INITIAL);
  const uiRef = useRef(ui);
  const commit = (next: UiState): void => {
    uiRef.current = next;
    setUi(next);
  };

  const [frame, setFrame] = useState(0);
  const animate = live.busy || live.status !== undefined;
  useEffect(() => {
    if (!animate) return;
    const timer = setInterval(() => setFrame((value) => (value + 1) % SPINNER.length), 100);
    return () => clearInterval(timer);
  }, [animate]);

  const [branch, setBranch] = useState<string | undefined>();
  useEffect(() => {
    if (live.busy) return;
    void props.branch().then(setBranch).catch(() => undefined);
  }, [live.busy]);

  const [custom, setCustom] = useState<CustomCommand[]>([]);
  useEffect(() => {
    void props.findCommands?.().then(setCustom).catch(() => undefined);
  }, []);

  const [models, setModels] = useState<{ provider: string; list: ModelInfo[] } | undefined>();
  const [providers, setProviders] = useState<ProviderStatus[] | undefined>();
  const loadModels = async (): Promise<ModelInfo[]> => {
    if (models !== undefined && models.provider === live.settings.provider) return models.list;
    const list = await controller.listModels().catch(() => []);
    setModels({ provider: live.settings.provider, list });
    return list;
  };
  const loadProviders = async (): Promise<ProviderStatus[]> => {
    if (providers !== undefined) return providers;
    const list = await controller.backend.detect().catch(() => []);
    setProviders(list);
    return list;
  };

  // ---- the menu -------------------------------------------------------------

  const token = ui.answer === undefined && ui.panel === undefined ? tokenAt(ui.editor) : undefined;
  const [files, setFiles] = useState<{ query: string; items: FileMatch[] }>({ query: "\0", items: [] });
  const fileQuery = token?.kind === "file" ? token.query : undefined;
  useEffect(() => {
    if (fileQuery === undefined || props.findFiles === undefined) return;
    let current = true;
    const timer = setTimeout(() => {
      void props.findFiles!(fileQuery)
        .then((items) => current && setFiles({ query: fileQuery, items: items.slice(0, 40) }))
        .catch(() => undefined);
    }, 40);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [fileQuery]);
  const valueCommand = token?.kind === "value" ? token.command : undefined;
  useEffect(() => {
    if (valueCommand === "model") void loadModels();
    if (valueCommand === "agent") void loadProviders();
  }, [valueCommand, live.settings.provider]);

  /** A value menu's options; `loaded` overrides lists just fetched, before their state lands. */
  const valueOptions = (command: ValueCommand, loaded: { models?: ModelInfo[]; providers?: ProviderStatus[] } = {}): ValueOption[] => {
    const settings = live.settings;
    switch (command) {
      case "model":
        return (loaded.models ?? (models?.provider === settings.provider ? models.list : []))
          .filter((model) => !model.hidden)
          .map((model) => ({
            value: model.id,
            ...(model.displayName !== model.id ? { label: `${model.displayName}` } : {}),
            detail: [model.id !== model.displayName ? model.id : undefined, model.isDefault ? "default" : undefined, model.description].filter(Boolean).join(" · "),
            current: model.id === (controller.currentModel ?? (model.isDefault ? model.id : undefined)),
          }));
      case "effort": {
        const model = (loaded.models ?? models?.list)?.find((entry) => entry.id === controller.currentModel);
        const levels = (model?.reasoningEfforts?.filter(isEffort) as ReasoningEffort[] | undefined) ?? [...EFFORTS];
        return [
          { value: "default", detail: "the agent's own", current: controller.currentEffort === undefined },
          ...levels.map((level) => ({ value: level, current: controller.currentEffort === level })),
        ];
      }
      case "mode":
        return modeOptions(controller.backend.permissionModes, settings.provider, controller.backend.remote)
          .map(({ value, label, command, detail }) => ({
            value: command,
            label,
            detail,
            current: value === settings.mode,
          }));
      case "agent":
        return (loaded.providers ?? providers ?? PROVIDER_IDS.map((provider) => ({ provider, installed: true }) as ProviderStatus)).map((status) => ({
          value: status.provider,
          label: PROVIDER_LABELS[status.provider],
          detail: !status.installed ? "not installed" : status.authenticated === false ? "not signed in" : (status.version ?? ""),
          current: status.provider === settings.provider,
        }));
    }
  };

  const suggestions: Suggestion[] = useMemo(() => {
    if (token === undefined || ui.menuClosedFor === ui.editor.text) return [];
    if (token.kind === "command") return commandSuggestions(token, custom);
    if (token.kind === "value") return valueSuggestions(token, valueOptions(token.command));
    if (files.query !== token.query && files.items.length === 0) return [];
    return fileSuggestions(token, files.items);
  }, [token?.kind, token?.query, token?.start, ui.menuClosedFor, ui.editor.text, custom, files, models, providers, live.settings]);
  const menuIndex = Math.min(ui.menuIndex, Math.max(0, suggestions.length - 1));

  // ---- actions --------------------------------------------------------------

  const agentName = PROVIDER_LABELS[live.settings.provider];

  const flash = (hint: string | undefined): void => commit({ ...uiRef.current, hint });

  const openPicker = async (command: ValueCommand): Promise<void> => {
    const loaded: { models?: ModelInfo[]; providers?: ProviderStatus[] } = {};
    if (command === "model" || command === "effort") loaded.models = await loadModels();
    if (command === "model" && loaded.models!.length === 0) {
      controller.note(`${agentName} lists no models; /model <id> sets one by name.`, "warning");
      return;
    }
    if (command === "agent") loaded.providers = await loadProviders();
    const options = valueOptions(command, loaded);
    if (command === "mode" && options.length === 0) {
      controller.note("Permissions are restricted on this machine.");
      return;
    }
    const titles: Record<ValueCommand, string> = { model: "Model", effort: "Reasoning effort", mode: "Mode", agent: "Agent" };
    const current = Math.max(0, options.findIndex((option) => option.current));
    commit({ ...uiRef.current, panel: { kind: "picker", title: titles[command], options, index: current, command } });
  };

  const where = (settings: ChatSettings): string => (controller.backend.remote ? `${settings.cwd} on ${controller.backend.label}` : props.where);

  const applyValue = async (command: ValueCommand, value: string): Promise<void> => {
    try {
      switch (command) {
        case "model":
          await controller.setModel(value);
          controller.note(`Model: ${value}`);
          break;
        case "effort":
          if (value !== "default" && !isEffort(value)) throw new Error(`No effort "${value}"`);
          controller.setEffort(value as ReasoningEffort | "default");
          controller.note(`Effort: ${value}`);
          break;
        case "mode": {
          const mode = parseChatMode(value);
          if (!mode) throw new Error(`Choose ${MODE_OPTIONS.map((option) => option.command).join(", ")}.`);
          await controller.setMode(mode);
          controller.note(`Mode: ${modeLabel(mode)}. ${modeDetail(mode)}`);
          break;
        }
        case "agent": {
          const id = value.toLowerCase();
          if (!isProvider(id)) throw new Error(`No agent "${value}"`);
          const { model: _model, ...rest } = live.settings;
          await controller.restart({ ...rest, provider: id }, where(live.settings));
          break;
        }
      }
    } catch (error) {
      controller.note((error as Error).message, "warning");
    }
  };

  const statusRows = (): [string, string][] => {
    const settings = live.settings;
    const rows: [string, string][] = [
      ["agent", `${PROVIDER_LABELS[settings.provider]} (${settings.provider})`],
      ["model", controller.currentModel ?? "default"],
      ["effort", controller.currentEffort ?? "default"],
      ["mode", `${modeLabel(settings.mode, settings.provider, controller.backend.remote)}: ${modeDetail(settings.mode, settings.provider, controller.backend.remote)}`],
      ["folder", where(settings) + (branch ? ` (${branch})` : "")],
      ["session", live.nativeSessionId ?? (live.hasSession ? "begins with the first message" : "none")],
    ];
    const context = contextText(live.usage);
    if (context !== undefined) rows.push(["context", `${context}${live.usage.contextUsed !== undefined && live.usage.contextWindow ? ` (${live.usage.contextUsed.toLocaleString()} of ${live.usage.contextWindow.toLocaleString()} tokens)` : ""}`]);
    for (const limit of live.limits) {
      if (limit.usedPercent === undefined) continue;
      const window = limit.windowMinutes === undefined ? "" : limit.windowMinutes >= 1440 ? ` of ${Math.round(limit.windowMinutes / 1440)}d` : ` of ${Math.round(limit.windowMinutes / 60)}h`;
      rows.push(["limit", `${Math.round(limit.usedPercent)}% used${window} (${limit.name})`]);
    }
    return rows;
  };

  /** Enter in the box. */
  const submit = (raw: string): void => {
    const text = raw.replace(/^(\s*\n)+|\s+$/g, "");
    if (text === "") return;
    history.add(text);
    if (text.startsWith("/") && !text.includes("\n")) {
      const [name = "", ...rest] = text.slice(1).split(/\s+/);
      const arg = rest.join(" ").trim();
      const builtin = BUILTINS.find((entry) => entry.name === name.toLowerCase());
      if (builtin !== undefined) {
        runBuiltin(builtin.name, arg, text);
        return;
      }
      const command = findCustomCommand(custom, name);
      // Claude Code runs its own commands and skills; everyone else gets them written out.
      if (command !== undefined && (live.settings.provider !== "claude" || !command.readByClaude || command.name !== name)) {
        controller.send(expandCommand(command, arg), text);
        return;
      }
    }
    controller.send(text);
  };

  const runBuiltin = (name: string, arg: string, typed: string): void => {
    const quiet = name === "clear" || name === "exit";
    if (!quiet) controller.post({ kind: "user", text: typed });
    switch (name) {
      case "model":
      case "effort":
      case "mode":
      case "agent":
        void (arg ? applyValue(name, arg) : openPicker(name));
        break;
      case "new":
        void controller.restart(live.settings, where(live.settings));
        break;
      case "steer":
        void controller.steer().then((steered) => {
          if (!steered) controller.note("Nothing is queued.");
        });
        break;
      case "stop":
        if (live.busy) controller.stop();
        else controller.note("Nothing is running.");
        break;
      case "status":
        controller.post({ kind: "status", rows: statusRows() });
        break;
      case "help":
        controller.post({ kind: "help" });
        break;
      case "clear":
        props.clearScreen();
        break;
      case "exit":
        props.quit();
        break;
    }
  };

  const accept = (suggestion: Suggestion, andSubmit: boolean): void => {
    const state = uiRef.current;
    const editor = edit.replaceRange(state.editor, suggestion.start, suggestion.end, suggestion.replacement);
    if (andSubmit && suggestion.submit) {
      commit({ ...state, editor: edit.EMPTY, menuIndex: 0, recall: { index: 0, draft: "" } });
      submit(editor.text);
      return;
    }
    commit({ ...state, editor, menuIndex: 0 });
  };

  // ---- answering ------------------------------------------------------------

  const approval = live.approvals[0];
  const answer: AnswerUi | undefined =
    approval === undefined
      ? undefined
      : ui.answer?.requestId === approval.request.id
        ? ui.answer
        : { requestId: approval.request.id, index: 0, question: 0, picked: [], answers: {} };

  const answerKey = (request: PermissionRequest, state: AnswerUi, text: string | undefined, key: Key): void => {
    const set = (next: AnswerUi | undefined) => commit({ ...uiRef.current, answer: next });
    const questions = request.questions ?? [];
    // Typing in the panel's own box: a reason, or an answer.
    const typing = state.reason ?? state.typing;
    if (typing !== undefined) {
      const field = state.reason !== undefined ? "reason" : "typing";
      if (key.name === "escape") {
        const { [field]: _dropped, ...rest } = state;
        set({ ...rest, error: undefined } as AnswerUi);
        return;
      }
      if (key.name === "return" && !key.meta) {
        if (field === "reason") {
          const message = typing.text.trim();
          controller.resolveApproval(request.id, { behavior: "deny", ...(message ? { message } : {}) }, { answer: message ? `Denied: ${message}` : "Denied", tone: "deny", title: approvalTitle(request, base) });
          set(undefined);
          return;
        }
        const question = questions[state.question]!;
        const problem = typedProblem(question, typing.text);
        if (problem !== undefined) {
          set({ ...state, error: problem });
          return;
        }
        nextQuestion(request, { ...state, typing: undefined, error: undefined }, typing.text.trim() ? [typing.text.trim()] : undefined);
        return;
      }
      const edited = editKey(typing, text, key);
      if (edited !== undefined) set({ ...state, [field]: edited, error: undefined });
      return;
    }

    if (questions.length > 0) {
      const question = questions[state.question]!;
      if (typedOnly(question)) {
        if (key.name === "escape") {
          controller.resolveApproval(request.id, { behavior: "deny" }, { answer: "Declined", tone: "deny" });
          set(undefined);
          return;
        }
        set({ ...state, typing: editKey(edit.EMPTY, text, key) ?? edit.EMPTY });
        return;
      }
      const choices = questionChoices(question);
      const move = (delta: number) => set({ ...state, index: (state.index + delta + choices.length) % choices.length });
      const choose = (index: number) => {
        const choice = choices[index]!;
        if (choice.kind === "other") return set({ ...state, index, typing: edit.EMPTY });
        if (choice.kind === "skip") return nextQuestion(request, { ...state, index }, undefined);
        if (question.multiSelect) {
          const picked = state.picked.includes(choice.label) ? state.picked.filter((label) => label !== choice.label) : [...state.picked, choice.label];
          return set({ ...state, index, picked });
        }
        return nextQuestion(request, { ...state, index }, [choice.label]);
      };
      if (key.name === "escape") {
        controller.resolveApproval(request.id, { behavior: "deny" }, { answer: "Declined", tone: "deny" });
        set(undefined);
      } else if (key.name === "up" || (key.ctrl && key.name === "p")) move(-1);
      else if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "tab") move(1);
      else if (key.name === "space" && question.multiSelect) choose(state.index);
      else if (key.name === "return") {
        if (question.multiSelect && choices[state.index]!.kind === "option") {
          if (state.picked.length === 0 && !question.optional) set({ ...state, error: "Pick at least one (space), or esc to decline" });
          else nextQuestion(request, state, state.picked.length > 0 ? state.picked : undefined);
        } else choose(state.index);
      } else if (text !== undefined && /^[1-9]$/.test(text) && Number(text) <= choices.length) choose(Number(text) - 1);
      return;
    }

    const choices = approvalChoices(request, agentName);
    const choose = (index: number) => {
      const choice = choices[index]!;
      if (choice.response === "reason") {
        set({ ...state, index, reason: edit.EMPTY });
        return;
      }
      controller.resolveApproval(request.id, choice.response, choice.answer !== undefined ? { answer: choice.answer, tone: choice.tone, title: approvalTitle(request, base) } : undefined);
      set(undefined);
    };
    if (key.name === "escape") {
      controller.resolveApproval(request.id, { behavior: "deny" }, { answer: "Denied", tone: "deny", title: approvalTitle(request, base) });
      set(undefined);
    } else if (key.name === "up" || (key.ctrl && key.name === "p")) set({ ...state, index: (state.index + choices.length - 1) % choices.length });
    else if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "tab") set({ ...state, index: (state.index + 1) % choices.length });
    else if (key.name === "return") choose(state.index);
    else if (text !== undefined && /^[1-9]$/.test(text) && Number(text) <= choices.length) choose(Number(text) - 1);
    else if (text !== undefined) {
      const index = choices.findIndex((choice) => choice.key === text.toLowerCase());
      if (index >= 0) choose(index);
    }
  };

  const nextQuestion = (request: PermissionRequest, state: AnswerUi, picks: string[] | undefined): void => {
    const questions = request.questions ?? [];
    const question = questions[state.question]!;
    const answers = picks !== undefined ? { ...state.answers, [question.id]: picks } : state.answers;
    if (state.question + 1 < questions.length) {
      commit({ ...uiRef.current, answer: { ...state, question: state.question + 1, index: 0, picked: [], answers, error: undefined } });
      return;
    }
    const summary = questions
      .map((entry) => answers[entry.id])
      .filter((value): value is string[] => value !== undefined)
      .map((value, index) => (questions[index]?.secret ? "••••••" : value.join(", ")))
      .join(" · ");
    controller.resolveApproval(request.id, { behavior: "allow", answers }, { answer: summary ? `Answered: ${summary}` : "Answered", tone: "allow" });
    commit({ ...uiRef.current, answer: undefined });
  };

  // ---- keys -----------------------------------------------------------------

  /** A key as an edit to a box; undefined when it isn't one. */
  const editKey = (state: EditorState, text: string | undefined, key: Key): EditorState | undefined => {
    if (key.name === "backspace") return key.meta || key.ctrl ? edit.deleteWordBefore(state) : edit.backspace(state);
    if (key.name === "delete") return key.meta ? edit.deleteWordAfter(state) : edit.deleteForward(state);
    if (key.name === "left") return key.ctrl || key.meta ? edit.wordLeft(state) : edit.left(state);
    if (key.name === "right") return key.ctrl || key.meta ? edit.wordRight(state) : edit.right(state);
    if (key.name === "home" || (key.ctrl && key.name === "a")) return edit.lineStart(state);
    if (key.name === "end" || (key.ctrl && key.name === "e")) return edit.lineEnd(state);
    if (key.ctrl && key.name === "b") return edit.left(state);
    if (key.ctrl && key.name === "f") return edit.right(state);
    if (key.meta && key.name === "b") return edit.wordLeft(state);
    if (key.meta && key.name === "f") return edit.wordRight(state);
    if (key.meta && key.name === "d") return edit.deleteWordAfter(state);
    if (key.ctrl && key.name === "w") return edit.deleteWordBefore(state);
    if (key.ctrl && key.name === "u") return edit.killToLineStart(state);
    if (key.ctrl && key.name === "k") return edit.killToLineEnd(state);
    if (key.ctrl && key.name === "h") return edit.backspace(state);
    if (text !== undefined && !key.ctrl && !key.meta && PRINTABLE.test(text)) return edit.insert(state, text);
    return undefined;
  };

  const handleKey = (text: string | undefined, key: Key): void => {
    let state = uiRef.current;
    const now = Date.now();

    // A bracketed paste arrives key by key; it goes in whole, line breaks and all.
    if (key.name === "paste-start") {
      commit({ ...state, pasting: "" });
      return;
    }
    if (state.pasting !== undefined) {
      if (key.name === "paste-end") {
        const pasted = edit.normalizePaste(state.pasting);
        const { pasting: _done, ...rest } = state;
        const target = state.answer?.reason ?? state.answer?.typing;
        if (target !== undefined && state.answer !== undefined) {
          const field = state.answer.reason !== undefined ? "reason" : "typing";
          commit({ ...rest, answer: { ...state.answer, [field]: edit.insert(target, pasted) } });
        } else commit({ ...rest, editor: edit.insert(state.editor, pasted), hint: undefined });
        return;
      }
      const piece = key.name === "return" || key.name === "enter" ? "\n" : (text ?? "");
      state = { ...state, pasting: state.pasting + piece };
      uiRef.current = state;
      return;
    }

    if (state.hint !== undefined && !(key.name === "escape" || (key.ctrl && key.name === "c"))) state = { ...state, hint: undefined };

    // Ctrl+C: clear the box, stop the turn, or (twice) quit.
    if (key.ctrl && key.name === "c") {
      if (approval !== undefined && answer !== undefined) {
        controller.resolveApproval(approval.request.id, { behavior: "deny" }, { answer: "Denied", tone: "deny", title: approvalTitle(approval.request, base) });
        commit({ ...state, answer: undefined });
        return;
      }
      if (state.panel !== undefined) return commit({ ...state, panel: undefined });
      if (state.editor.text !== "") return commit({ ...state, editor: edit.EMPTY, hint: undefined, armed: undefined });
      if (live.busy) {
        controller.stop();
        return commit({ ...state, hint: undefined });
      }
      if (state.armed?.key === "ctrl-c" && now - state.armed.at < DOUBLE_PRESS_MS) {
        props.quit();
        return;
      }
      return commit({ ...state, armed: { key: "ctrl-c", at: now }, hint: "Press ctrl+c again to quit" });
    }

    if (approval !== undefined && answer !== undefined) {
      uiRef.current = { ...state, answer };
      answerKey(approval.request, answer, text, key);
      return;
    }

    if (state.panel?.kind === "help") {
      commit({ ...state, panel: undefined });
      return;
    }
    if (state.panel?.kind === "picker") {
      const panel = state.panel;
      const pick = (index: number) => {
        commit({ ...state, panel: undefined });
        void applyValue(panel.command, panel.options[index]!.value);
      };
      if (key.name === "escape") commit({ ...state, panel: undefined });
      else if (key.name === "up" || (key.ctrl && key.name === "p")) commit({ ...state, panel: { ...panel, index: (panel.index + panel.options.length - 1) % panel.options.length } });
      else if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "tab") commit({ ...state, panel: { ...panel, index: (panel.index + 1) % panel.options.length } });
      else if (key.name === "return") pick(panel.index);
      else if (text !== undefined && /^[1-9]$/.test(text) && Number(text) <= panel.options.length) pick(Number(text) - 1);
      return;
    }

    // The menu takes the keys that move in it.
    if (suggestions.length > 0) {
      if (key.name === "up" || (key.ctrl && key.name === "p")) return commit({ ...state, menuIndex: (menuIndex + suggestions.length - 1) % suggestions.length });
      if (key.name === "down" || (key.ctrl && key.name === "n")) return commit({ ...state, menuIndex: (menuIndex + 1) % suggestions.length });
      if (key.name === "tab" && !key.shift) {
        uiRef.current = state;
        return accept(suggestions[menuIndex]!, false);
      }
      if (key.name === "return" && !key.meta) {
        uiRef.current = state;
        const suggestion = suggestions[menuIndex]!;
        // Enter on what's already typed out in full runs it, rather than filling it in again.
        return accept(suggestion, true);
      }
      if (key.name === "escape") return commit({ ...state, menuClosedFor: state.editor.text });
    }

    if (key.name === "escape") {
      if (live.busy) {
        controller.stop();
        return commit({ ...state, armed: undefined });
      }
      if (state.editor.text === "") return commit(state);
      if (state.armed?.key === "esc" && now - state.armed.at < DOUBLE_PRESS_MS) return commit({ ...state, editor: edit.EMPTY, armed: undefined, hint: undefined });
      return commit({ ...state, armed: { key: "esc", at: now }, hint: "Press esc again to clear" });
    }
    if (key.name === "tab" && key.shift) {
      const mode = nextMode(live.settings.mode, controller.backend.permissionModes, live.settings.provider, controller.backend.remote);
      if (mode !== live.settings.mode) void controller.setMode(mode).catch((error: unknown) => controller.note((error as Error).message, "warning"));
      return commit(state);
    }
    if (key.ctrl && key.name === "d") {
      if (state.editor.text === "") props.quit();
      else commit({ ...state, editor: edit.deleteForward(state.editor) });
      return;
    }
    if (key.ctrl && key.name === "l") {
      props.clearScreen();
      return commit(state);
    }
    // New lines: Alt+Enter, Ctrl+J, Shift+Enter where the terminal tells it apart, or a backslash before Enter.
    if ((key.name === "return" && key.meta) || key.name === "enter" || key.sequence === "\x1b[13;2u" || key.sequence === "\x1b[27;2;13~") {
      return commit({ ...state, editor: edit.insert(state.editor, "\n") });
    }
    if (key.name === "return") {
      const { editor } = state;
      if (editor.text.slice(0, editor.cursor).endsWith("\\")) {
        return commit({ ...state, editor: edit.insert(edit.backspace(editor), "\n") });
      }
      commit({ ...state, editor: edit.EMPTY, menuIndex: 0, recall: { index: 0, draft: "" }, menuClosedFor: undefined });
      submit(editor.text);
      return;
    }
    if (text === "?" && state.editor.text === "") return commit({ ...state, panel: { kind: "help" } });
    if (key.name === "up" || key.name === "down" || (key.ctrl && (key.name === "p" || key.name === "n"))) {
      const older = key.name === "up" || key.name === "p";
      const moved = older ? edit.up(state.editor) : edit.down(state.editor);
      if (moved !== undefined) return commit({ ...state, editor: moved });
      const recalled = recall(history.entries, state.recall, older ? "older" : "newer", state.editor.text);
      if (recalled === undefined) return commit(state);
      return commit({ ...state, recall: recalled.state, editor: edit.at(recalled.text), menuClosedFor: recalled.text });
    }
    const edited = editKey(state.editor, text, key);
    if (edited !== undefined) {
      commit({ ...state, editor: edited, menuIndex: edited.text === state.editor.text ? state.menuIndex : 0, armed: undefined });
      return;
    }
    commit(state);
  };

  const handleRef = useRef(handleKey);
  handleRef.current = handleKey;
  useEffect(() => props.onKeys((text, key) => handleRef.current(text, key)), []);

  // ---- drawing --------------------------------------------------------------

  const context = { width, style, base };
  const spinner = style.accent(SPINNER[frame]!);

  // The reply still coming in; only its last lines when it's taller than the room left.
  const streamLines = live.streaming ? renderMarkdown(live.streaming, width, style) : [];
  const room = Math.max(4, rows - 14);
  const clipped = streamLines.length > room ? [style.gray("  ⋮"), ...streamLines.slice(-room)] : streamLines;

  const last = entries[entries.length - 1]?.kind;
  const afterWork = last === "tool" || last === "thought" || last === "checklist" || last === "answer" || last === "notice";
  const elapsed = live.turnStartedAt !== undefined ? formatElapsed(Date.now() - live.turnStartedAt) : undefined;
  const activity = approval !== undefined ? "Waiting for you" : (live.status ?? (live.thinking ? "Thinking" : live.streaming ? "Writing" : live.tools.length > 0 ? "Working" : "Working"));

  return (
    <>
      <Static key={generation} items={entries as typeof entries[number][]}>
        {(entry, index) => <Text key={entry.id}>{drawEntry(entry, entries[index - 1], context)}</Text>}
      </Static>
      <Box flexDirection="column">
        {clipped.length > 0 && (
          <Box marginTop={1} flexDirection="column">
            <Text>{clipped.join("\n")}</Text>
          </Box>
        )}
        {live.tools.length > 0 && (
          <Box marginTop={clipped.length > 0 || !afterWork ? 1 : 0} flexDirection="column">
            {live.tools.map((running) => {
              const { action, detail } = toolWords(running.tool, "running", base);
              const seconds = formatElapsed(Date.now() - running.startedAt);
              const head = `${running.nested ? "  " : ""}${spinner} ${style.bold(action)} ${style.gray(truncate(detail, Math.max(8, width - visibleWidth(action) - 12)))} ${style.gray(seconds)}`;
              const tail = running.tool.kind === "shell" ? outputTail(running.output, 2) : [];
              return (
                <Text key={running.tool.id}>
                  {[head, ...tail.map((line, lineIndex) => style.gray(`${lineIndex === 0 ? "  ⎿ " : "    "}${truncate(line, width - 5)}`))].join("\n")}
                </Text>
              );
            })}
          </Box>
        )}
        {(live.busy || live.status !== undefined) && (
          <Box marginTop={1}>
            <Text>
              {spinner} {style.accent(`${activity}…`)}{" "}
              {style.gray(`(${[elapsed, live.busy ? "esc to stop" : undefined].filter(Boolean).join(" · ")})`)}
            </Text>
          </Box>
        )}
        {live.queued.length > 0 && (
          <Box flexDirection="column" marginTop={live.busy ? 0 : 1}>
            {live.queued.map((queued, index) => (
              <Text key={queued.turnId}>
                {style.gray("  ⏎ ")}
                {truncate(queued.text.replace(/\n/g, " ⏎ "), width - 30)}
                {style.gray(index === 0 ? "  queued · /steer sends it now" : "  queued")}
              </Text>
            ))}
          </Box>
        )}
        {approval !== undefined && answer !== undefined ? (
          <AnswerPanel request={approval.request} state={answer} style={style} width={width} agent={agentName} waiting={live.approvals.length - 1} base={base} />
        ) : ui.panel?.kind === "picker" ? (
          <PickerPanel panel={ui.panel} style={style} width={width} />
        ) : (
          <>
            <Box marginTop={1} borderStyle="round" borderColor={live.busy ? "gray" : "blue"} paddingX={1} flexDirection="column">
              {ui.editor.text === "" ? (
                <Text>
                  {style.accent("›")} {style.inverse(" ")}
                  {style.gray(live.busy ? "Queue a message for after this turn" : `Ask ${agentName} · / for commands · @ for files`)}
                </Text>
              ) : (
                <Text>{withCaret(ui.editor, style).map((line, index) => `${index === 0 ? style.accent("›") : " "} ${line}`).join("\n")}</Text>
              )}
            </Box>
            {ui.panel?.kind === "help" ? (
              <HelpPanel style={style} width={width} />
            ) : (
              <Menu suggestions={suggestions} index={menuIndex} style={style} width={width} loading={token?.kind === "file" && files.query !== token.query} />
            )}
          </>
        )}
        {suggestions.length === 0 && ui.panel?.kind !== "help" && <Footer live={live} style={style} width={width} mode={modeLabel(live.settings.mode, live.settings.provider, controller.backend.remote)} hint={ui.hint} branch={branch} where={props.where} model={controller.currentModel} effort={controller.currentEffort} />}
      </Box>
    </>
  );
}

function Menu({ suggestions, index, style, width, loading }: { suggestions: Suggestion[]; index: number; style: Style; width: number; loading: boolean }) {
  if (suggestions.length === 0) return loading ? <Text>{style.gray("  Searching…")}</Text> : null;
  const first = Math.max(0, Math.min(index - Math.floor(MENU_ROWS / 2), suggestions.length - MENU_ROWS));
  const shown = suggestions.slice(first, first + MENU_ROWS);
  const labelWidth = Math.min(36, Math.max(...shown.map((suggestion) => visibleWidth(suggestion.label))));
  return (
    <Box flexDirection="column" paddingX={2}>
      {shown.map((suggestion, offset) => {
        const selected = first + offset === index;
        const label = pad(truncate(suggestion.label, labelWidth), labelWidth);
        const marker = suggestion.current ? style.green("●") : " ";
        const detail = suggestion.detail ? style.gray(truncate(suggestion.detail, Math.max(10, width - labelWidth - 8))) : "";
        return (
          <Text key={suggestion.key}>
            {selected ? style.accent("❯") : " "}
            {marker}{selected ? style.accent(style.bold(label)) : label}  {detail}
          </Text>
        );
      })}
      <Text>
        {style.gray(
          `  ${suggestions.length > MENU_ROWS ? `${index + 1}/${suggestions.length} · ` : ""}↑↓ to move · ${suggestions[index]?.submit ? "tab to fill in · enter to run" : "tab or enter to fill in"} · esc to close`,
        )}
      </Text>
    </Box>
  );
}

function PickerPanel({ panel, style, width }: { panel: Extract<Panel, { kind: "picker" }>; style: Style; width: number }) {
  const rows = 12;
  const first = Math.max(0, Math.min(panel.index - Math.floor(rows / 2), panel.options.length - rows));
  const shown = panel.options.slice(first, first + rows);
  const labelWidth = Math.min(32, Math.max(...shown.map((option) => visibleWidth(option.label ?? option.value))));
  return (
    <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor="blue" paddingX={1}>
      <Text>{style.bold(panel.title)}</Text>
      <Text> </Text>
      {shown.map((option, offset) => {
        const index = first + offset;
        const selected = index === panel.index;
        const label = pad(truncate(option.label ?? option.value, labelWidth), labelWidth);
        return (
          <Text key={option.value}>
            {selected ? style.accent("❯ ") : "  "}
            {style.gray(`${index + 1}.`.padEnd(4))}
            {selected ? style.accent(style.bold(label)) : label} {option.current ? style.green("●") : " "}{" "}
            {option.detail ? style.gray(truncate(option.detail, Math.max(10, width - labelWidth - 16))) : ""}
          </Text>
        );
      })}
      <Text> </Text>
      <Text>{style.gray("↑↓ to move · enter to pick · esc to cancel")}</Text>
    </Box>
  );
}

function HelpPanel({ style, width }: { style: Style; width: number }) {
  const left = Math.max(...SHORTCUTS.map(([key]) => key.length));
  return (
    <Box flexDirection="column" paddingX={2}>
      {SHORTCUTS.map(([key, text]) => (
        <Text key={key}>
          {style.accent(key.padEnd(left))}  {style.gray(truncate(text, width - left - 6))}
        </Text>
      ))}
    </Box>
  );
}

function AnswerPanel({
  request,
  state,
  style,
  width,
  agent,
  waiting,
  base,
}: {
  request: PermissionRequest;
  state: AnswerUi;
  style: Style;
  width: number;
  agent: string;
  waiting: number;
  base: PathBase;
}) {
  const inner = width - 4;
  const lines: string[] = [];
  const questions = request.questions ?? [];
  let footer: string;
  if (questions.length > 0) {
    const question = questions[state.question]!;
    const chip = question.header ?? request.title;
    lines.push(`${style.inverse(` ${chip} `)}${questions.length > 1 ? style.gray(`  ${state.question + 1} of ${questions.length}`) : ""}`);
    lines.push("");
    lines.push(...wrapText(style.bold(question.question), inner));
    lines.push("");
    if (state.typing !== undefined || typedOnly(question)) {
      const typing = state.typing ?? edit.EMPTY;
      lines.push(...withCaret(typing, style, question.secret).map((line, index) => `${index === 0 ? style.accent("›") : " "} ${line}`));
      footer = "enter to send · esc to go back";
      if (typedOnly(question)) footer = "enter to send · esc to decline";
    } else {
      questionChoices(question).forEach((choice, index) => {
        const selected = index === state.index;
        const box = question.multiSelect && choice.kind === "option" ? (state.picked.includes(choice.label) ? style.green("[x] ") : "[ ] ") : "";
        const label = selected ? style.accent(style.bold(choice.label)) : choice.kind === "option" ? choice.label : style.gray(choice.label);
        const prefix = `${selected ? style.accent("❯") : " "} ${style.gray(`${index + 1}.`)} ${box}`;
        lines.push(prefix + label);
        // Descriptions sit under their label, past the number and the box.
        const indent = " ".repeat(visibleWidth(prefix));
        if (choice.description) lines.push(...wrapText(style.gray(choice.description), inner - indent.length).map((line) => indent + line));
      });
      footer = question.multiSelect ? "space to pick · enter to send · esc to decline" : "↑↓ or number · enter to choose · esc to decline";
    }
  } else {
    lines.push(style.bold(approvalTitle(request, base)));
    const body: string[] = [];
    if (request.command !== undefined && request.command !== request.title) {
      body.push(...wrapText(style.cyan(request.command), inner - 2).map((line, index) => `${index === 0 ? style.gray("$") : " "} ${line}`));
    }
    for (const change of request.changes ?? []) {
      body.push(style.bold(shortPath(change.path, base)));
      if (change.diff) body.push(...diffLines(change.diff, true, inner, style, 14).lines);
    }
    if (request.detail !== undefined && request.detail.trim() && request.detail !== request.command) {
      body.push(...wrapText(style.gray(request.detail.trim()), inner));
    }
    const limit = 18;
    if (body.length > 0) lines.push("", ...(body.length > limit ? [...body.slice(0, limit), style.gray(`… ${body.length - limit} more lines`)] : body));
    lines.push("");
    approvalChoices(request, agent).forEach((choice, index) => {
      const selected = index === state.index;
      lines.push(`${selected ? style.accent("❯") : " "} ${style.gray(`${index + 1}.`)} ${selected ? style.accent(style.bold(choice.label)) : choice.label}`);
    });
    if (state.reason !== undefined) {
      lines.push("", style.gray(`What should ${agent} do instead? (enter with nothing just denies)`));
      lines.push(...withCaret(state.reason, style).map((line, index) => `${index === 0 ? style.accent("›") : " "} ${line}`));
      footer = "enter to send · esc to go back";
    } else footer = "↑↓ or y/a/n · enter to choose · esc to deny";
  }
  if (state.error !== undefined) lines.push("", style.yellow(state.error));
  return (
    <Box marginTop={1} flexDirection="column">
      <Box borderStyle="round" borderColor="yellow" paddingX={1} flexDirection="column">
        <Text>{lines.join("\n")}</Text>
      </Box>
      <Text>{style.gray(`  ${footer}${waiting > 0 ? ` · ${waiting} more waiting` : ""}`)}</Text>
    </Box>
  );
}

function wrapText(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => wrap(line, width));
}

function Footer({
  live,
  style,
  width,
  mode,
  hint,
  branch,
  where,
  model,
  effort,
}: {
  live: LiveState;
  style: Style;
  width: number;
  mode: string;
  hint: string | undefined;
  branch: string | undefined;
  where: string;
  model: string | undefined;
  effort: string | undefined;
}) {
  const left = hint !== undefined ? style.yellow(hint) : `${modeMark(live.settings.mode, mode, style)} ${style.gray("· shift+tab")}`;
  const context = contextText(live.usage);
  const right = [model ?? "default model", effort, context, branch ? `⎇ ${branch}` : where].filter(Boolean).join(" · ");
  const room = width - visibleWidth(left) - 4;
  return (
    <Box paddingX={1} justifyContent="space-between" width={width}>
      <Text>{left}</Text>
      <Text>{style.gray(truncate(right, Math.max(10, room)))}</Text>
    </Box>
  );
}
