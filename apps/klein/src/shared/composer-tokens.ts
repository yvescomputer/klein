// Reading what's typed into a composer: the `@mention` or `/command` under
// the caret, and what a custom command expands to. Shared by the app's
// composer and `klein chat`.
import type { CustomCommand, FileMatch } from "./ipc.js";

/** The custom command `/name` means: one with exactly that name, else a namespaced one. */
export function findCustomCommand(commands: readonly CustomCommand[], name: string): CustomCommand | undefined {
  const exact = commands.find((command) => command.name === name);
  if (exact !== undefined) return exact;
  const namespaced = /^(project|user):(.+)$/.exec(name);
  return namespaced
    ? commands.find((command) => command.source === namespaced[1] && command.name === namespaced[2])
    : undefined;
}

/**
 * The `@mention` a picked path becomes. A path with spaces is quoted, and a
 * folder's quote is left open so the menu can go on into it.
 */
export function mentionFor(match: FileMatch): string {
  if (!/\s/.test(match.path)) return `@${match.path}${match.directory ? "" : " "}`;
  return match.directory ? `@"${match.path}` : `@"${match.path}" `;
}

/** Where an `@mention` or leading `/command` is being typed, if the caret is in one. */
export function activeToken(
  value: string,
  caret: number,
): { kind: "file" | "command"; query: string; start: number } | undefined {
  const before = value.slice(0, caret);
  const slash = /^\/([^\s]*)$/.exec(before);
  if (slash) return { kind: "command", query: slash[1] ?? "", start: 0 };
  // A quoted mention (`@"My Folder/`) runs on through spaces until its quote closes or the line ends.
  const quoted = /(^|\s)@"([^"\n]*)$/.exec(before);
  if (quoted) {
    return { kind: "file", query: quoted[2] ?? "", start: before.length - (quoted[2]?.length ?? 0) - 2 };
  }
  const mention = /(^|\s)@([^\s@]*)$/.exec(before);
  if (mention) {
    return { kind: "file", query: mention[2] ?? "", start: before.length - (mention[2]?.length ?? 0) - 1 };
  }
  return undefined;
}

/**
 * Turn `/name args` into the prompt to send, for a custom command the agent
 * can't run natively: its body with `$ARGUMENTS`, `$1`… filled in (or the
 * arguments appended when the body has no placeholder).
 */
export function expandCommand(command: CustomCommand, args: string): string {
  const body = command.body.trim();
  if (command.kind === "skill") {
    return `Use the "${command.name}" skill for this.${args ? `\n\n${args}` : ""}\n\n<skill>\n${body}\n</skill>`;
  }
  const positional = args.split(/\s+/).filter(Boolean);
  let used = false;
  const filled = body
    .replace(/\$ARGUMENTS/g, () => {
      used = true;
      return args;
    })
    .replace(/\$(\d)/g, (_match, digit: string) => {
      used = true;
      return positional[Number(digit) - 1] ?? "";
    });
  return used || !args ? filled : `${filled}\n\n${args}`;
}
