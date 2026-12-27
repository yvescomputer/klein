import { formatAccelerator, SHORTCUTS, type MenuCommand } from "../shared/ipc.js";

/** A menu command's keys as this machine writes them (⌘K, Ctrl+K), for hints and tooltips. */
export function keysFor(command: MenuCommand): string {
  return shortcutLabel(SHORTCUTS[command]);
}

export function shortcutLabel(accelerator: string): string {
  const platform = document.body.dataset["platform"] ?? (navigator.userAgent.includes("Mac") ? "darwin" : "linux");
  return formatAccelerator(accelerator, platform);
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
