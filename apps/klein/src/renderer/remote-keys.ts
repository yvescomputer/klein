// What a keyboard event means to another computer. Characters travel as text,
// so its layout doesn't matter; keys that act, and chords, travel as keys
// named after a US keyboard (see RemoteClientMessage). Shift and Option are
// held back until a chord needs them: for a character, this computer's layout
// has used them already, and Shift on its own would only get in the way there.
import type { RemoteClientMessage } from "../shared/remote.js";

export interface RemoteKeyOptions {
  /** This computer is a Mac: Option types characters, and Command hides the key-ups under it. */
  mac: boolean;
  /** Control and Command trade places, so Copy is the same keys on both ends. */
  swap: boolean;
}

type KeyEvent = Pick<KeyboardEvent, "key" | "code" | "repeat" | "isComposing" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "getModifierState">;
/** What a click says too. */
type Modifiers = Pick<KeyEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "getModifierState">;

const MODIFIERS: Record<string, "Control" | "Alt" | "Shift" | "Meta"> = {
  ControlLeft: "Control", ControlRight: "Control", AltLeft: "Alt", AltRight: "Alt",
  ShiftLeft: "Shift", ShiftRight: "Shift", MetaLeft: "Meta", MetaRight: "Meta",
};
const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "OS", "Super", "AltGraph", "CapsLock", "NumLock", "ScrollLock", "Fn", "FnLock", "Hyper"]);
/** Named keys whose KeyboardEvent.key is also their code. */
const ACTING = /^(Backspace|Tab|Enter|Escape|Delete|Insert|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|PrintScreen|Pause|ContextMenu|F([1-9]|1\d|2[0-4]))$/;

/** Where a US keyboard has a character: its code, and whether it takes Shift. */
const US = new Map<string, [code: string, shift: boolean]>();
for (const [code, plain, shifted] of [
  ["Backquote", "`", "~"], ["Digit1", "1", "!"], ["Digit2", "2", "@"], ["Digit3", "3", "#"], ["Digit4", "4", "$"],
  ["Digit5", "5", "%"], ["Digit6", "6", "^"], ["Digit7", "7", "&"], ["Digit8", "8", "*"], ["Digit9", "9", "("],
  ["Digit0", "0", ")"], ["Minus", "-", "_"], ["Equal", "=", "+"], ["BracketLeft", "[", "{"], ["BracketRight", "]", "}"],
  ["Backslash", "\\", "|"], ["Semicolon", ";", ":"], ["Quote", "'", "\""], ["Comma", ",", "<"], ["Period", ".", ">"],
  ["Slash", "/", "?"], ["Space", " ", " "],
] as const) {
  US.set(shifted, [code, true]);
  US.set(plain, [code, false]);
}
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  US.set(letter, ["Key" + letter, true]);
  US.set(letter.toLowerCase(), ["Key" + letter, false]);
}

export class RemoteKeys {
  /** Modifiers held here, by code: whether the other computer knows. */
  readonly #modifiers = new Map<string, { sent: boolean; used: boolean }>();
  /** Keys held here, by the code of the event that pressed them: what was pressed there. */
  readonly #pressed = new Map<string, string[]>();
  #textId = 0;

  constructor(
    private readonly send: (message: RemoteClientMessage) => void,
    readonly options: RemoteKeyOptions,
  ) {}

  /** Something is held down there: the viewer pings while it is. */
  get holding(): boolean {
    return this.#pressed.size > 0 || [...this.#modifiers.values()].some(({ sent }) => sent);
  }

  /** false leaves the key to the text field, for dead keys and input methods. */
  down(event: KeyEvent): boolean {
    const { key, code } = event;
    if (event.isComposing || key === "Process" || key === "Unidentified") return false;
    if (MODIFIER_KEYS.has(key)) {
      // AltGr is part of typing a character, never sent.
      const name = key === "AltGraph" ? undefined : MODIFIERS[code];
      if (name === undefined || event.repeat) return true;
      this.#modifiers.set(code, { sent: false, used: false });
      if (name === "Control" || name === "Meta") this.#sendModifiers(true);
      return true;
    }
    this.#match(event);
    const typing = event.getModifierState("AltGraph");
    const chord = !typing && (event.ctrlKey || event.metaKey || (event.altKey && !this.options.mac));
    if (!chord && key === "Dead") return false;
    if (!chord && !ACTING.test(key)) {
      if ([...key].length > 1) return true;
      this.text(key);
      return true;
    }
    // A Mac says nothing when a key under Command goes up, so each is a tap.
    const tap = this.options.mac && event.metaKey;
    if (event.repeat && !tap) return true;
    const acting = ACTING.test(key);
    const [target, shift] = acting ? [code === "NumpadEnter" ? code : key, event.shiftKey] : this.#chordKey(event);
    if (!target) return true;
    this.#sendModifiers(shift);
    const keys = [target];
    if (shift && !event.shiftKey) keys.unshift("ShiftLeft");
    for (const pressed of keys) this.send({ t: "key", code: pressed, down: true });
    this.#pressed.set(code || key, keys);
    if (tap) this.#release(code || key);
    return true;
  }

  up(event: Pick<KeyEvent, "key" | "code">): void {
    const kind = MODIFIERS[event.code];
    // One that #match added may have been the other of the two.
    const own = !kind || this.#modifiers.has(event.code) ? event.code : [...this.#modifiers.keys()].find((code) => MODIFIERS[code] === kind);
    const held = own !== undefined ? this.#modifiers.get(own) : undefined;
    if (own !== undefined && held) {
      this.#modifiers.delete(own);
      const code = this.#there(own);
      // Pressed and let go on its own: some apps wait for just that.
      if (!held.sent && !held.used) this.send({ t: "key", code, down: true });
      if (held.sent || !held.used) this.send({ t: "key", code, down: false });
      return;
    }
    this.#release(event.code || event.key);
  }

  /** Characters, from a key or from the text field once a dead key or input method is done. */
  text(text: string): void {
    if (!text) return;
    // Whatever is still held there would turn them into shortcuts.
    this.#letGo(() => true);
    for (const held of this.#modifiers.values()) held.used = true;
    this.send({ t: "text", id: this.nextId(), text });
  }

  nextId(): number {
    return ++this.#textId;
  }

  /** Before a click, which may be a Shift- or Option-click. */
  beforeClick(event: Modifiers): void {
    this.#match(event);
    this.#sendModifiers(true);
  }

  /** The keyboard went elsewhere: nothing stays down there. */
  release(): void {
    this.#modifiers.clear();
    this.#pressed.clear();
  }

  #chordKey(event: KeyEvent): [code: string, shift: boolean] {
    const { key, code, shiftKey } = event;
    const us = US.get(key);
    // Not on a US keyboard (another script, or what Option makes of it): the key in that place.
    if (!us) return [code, shiftKey];
    const letter = us[0].startsWith("Key");
    // German Shift-7 is a slash: its Shift made the character, and isn't meant for the shortcut.
    return [us[0], letter ? shiftKey : us[1] || (shiftKey && us[0] === code)];
  }

  #there(code: string): string {
    if (!this.options.swap) return code;
    return code.startsWith("Control") ? code.replace("Control", "Meta") : code.startsWith("Meta") ? code.replace("Meta", "Control") : code;
  }

  #sendModifiers(shift: boolean): void {
    for (const [code, held] of this.#modifiers) {
      held.used = true;
      const wanted = shift || MODIFIERS[code] !== "Shift";
      if (held.sent !== wanted) this.send({ t: "key", code: this.#there(code), down: wanted });
      held.sent = wanted;
    }
  }

  #letGo(which: (code: string) => boolean): void {
    for (const [code, held] of this.#modifiers) {
      if (!held.sent || !which(code)) continue;
      held.sent = false;
      this.send({ t: "key", code: this.#there(code), down: false });
    }
  }

  /** Modifiers let go of, or pressed, where this window didn't see it. */
  #match(event: Modifiers): void {
    const down = { Control: event.ctrlKey, Alt: event.altKey, Shift: event.shiftKey, Meta: event.metaKey };
    this.#letGo((code) => !down[MODIFIERS[code]!]);
    for (const code of [...this.#modifiers.keys()]) if (!down[MODIFIERS[code]!]) this.#modifiers.delete(code);
    // AltGr can look like Control and Alt.
    if (event.getModifierState("AltGraph")) return;
    for (const kind of ["Control", "Alt", "Shift", "Meta"] as const) {
      if (down[kind] && ![...this.#modifiers.keys()].some((code) => MODIFIERS[code] === kind)) this.#modifiers.set(`${kind}Left`, { sent: false, used: false });
    }
  }

  #release(id: string): void {
    const keys = this.#pressed.get(id);
    this.#pressed.delete(id);
    for (const code of [...keys ?? []].reverse()) this.send({ t: "key", code, down: false });
  }
}
