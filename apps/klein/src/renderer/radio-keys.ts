import type { KeyboardEvent } from "react";

/** Match native radio navigation for custom icon and card pickers. */
export function radioKeys(event: KeyboardEvent<HTMLElement>): void {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || target.getAttribute("role") !== "radio") return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]:enabled')];
  const index = choices.indexOf(target);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowUp": next = (index + choices.length - 1) % choices.length; break;
    case "ArrowRight":
    case "ArrowDown": next = (index + 1) % choices.length; break;
    case "Home": next = 0; break;
    case "End": next = choices.length - 1; break;
    default: return;
  }
  event.preventDefault();
  choices[next]?.focus();
  if (next !== index) choices[next]?.click();
}
