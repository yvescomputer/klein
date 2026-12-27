import { useEffect, useState } from "react";
import { formatAccelerator, SHORTCUTS, type MenuCommand } from "../shared/ipc.js";
import { modalOpen } from "./hooks.js";

/** A menu command's keys as this machine writes them (⌘K, Ctrl+K), for hints and tooltips. */
export function keysFor(command: MenuCommand): string {
  return shortcutLabel(SHORTCUTS[command]);
}

export function shortcutLabel(accelerator: string): string {
  return formatAccelerator(accelerator, platform());
}

function platform(): string {
  return document.body.dataset["platform"] ?? (navigator.userAgent.includes("Mac") ? "darwin" : "linux");
}

/** Longer than Ctrl is down for in Ctrl+C and the like. */
export const HOLD_MS = 500;

/**
 * Whether Ctrl (⌘ on a Mac) is held by itself, waiting for the key that goes
 * with it. Any other key, a click or leaving the window ends it, except the
 * digits it is held for.
 */
export function useShortcutHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const own = platform() === "darwin" ? "Meta" : "Control";
    let timer: number | undefined;
    const stop = () => {
      window.clearTimeout(timer);
      setHeld(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === own) {
        if (event.repeat) return;
        window.clearTimeout(timer);
        if (event.shiftKey || event.altKey || (own === "Meta" ? event.ctrlKey : event.metaKey)) return;
        timer = window.setTimeout(() => { if (!modalOpen()) setHeld(true); }, HOLD_MS);
        return;
      }
      const kind = tabShortcut(event)?.kind;
      if (kind === "nth" || kind === "last") window.clearTimeout(timer);
      else stop();
    };
    const onKeyUp = (event: KeyboardEvent) => { if (event.key === own) stop(); };
    const listeners = [["keydown", onKeyDown], ["keyup", onKeyUp], ["pointerdown", stop], ["wheel", stop]] as const;
    for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, { capture: true, passive: true });
    // Not captured: a field losing the focus to another chat's is no blur of the window.
    window.addEventListener("blur", stop);
    return () => {
      window.clearTimeout(timer);
      for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true);
      window.removeEventListener("blur", stop);
    };
  }, []);
  return held;
}

/**
 * A held ⇧⌘ menu shortcut repeating. The menu runs its command on every
 * repeat, unless the page has handled the key.
 */
export function heldShortcut(event: Keys & Pick<KeyboardEvent, "repeat">, command: MenuCommand): boolean {
  if (!event.repeat || !event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return false;
  const letter = SHORTCUTS[command].split("+").at(-1)!;
  return event.key.toUpperCase() === letter || (event.code === `Key${letter}` && !/^[a-z]$/i.test(event.key));
}

/** A tab shortcut with no menu item to carry it, read from a keydown. */
export type TabShortcut =
  | { kind: "new" }
  | { kind: "nth"; index: number }
  | { kind: "last" }
  | { kind: "step"; direction: 1 | -1 };

type Keys = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

/**
 * ⌘N, ⌘1–8 / ⌘9 (last) and ⌃PageDown/PageUp. Layouts differ in what those
 * keys type: AZERTY needs Shift for digits and Cyrillic or Greek have no
 * "n", so digits go by physical key, and N does too when the key typed no
 * Latin letter — Dvorak and Colemak still get ⌘N where they type an N.
 */
export function tabShortcut(event: Keys): TabShortcut | undefined {
  // AltGr reports Ctrl+Alt on some systems, and types characters there.
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return undefined;
  if (event.ctrlKey && !event.shiftKey && (event.key === "PageDown" || event.key === "PageUp")) {
    return { kind: "step", direction: event.key === "PageDown" ? 1 : -1 };
  }
  const digit =
    /^Digit([1-9])$/.exec(event.code)?.[1] ?? (!event.shiftKey && /^[1-9]$/.test(event.key) ? event.key : undefined);
  if (digit !== undefined) return digit === "9" ? { kind: "last" } : { kind: "nth", index: Number(digit) - 1 };
  if (event.shiftKey) return undefined;
  if (event.key.toLowerCase() === "n" || (event.code === "KeyN" && !/^[a-z]$/i.test(event.key))) {
    return { kind: "new" };
  }
  return undefined;
}
