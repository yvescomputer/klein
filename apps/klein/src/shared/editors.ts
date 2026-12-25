/** Code editors by the command that starts them, as they call themselves. */
const EDITOR_NAMES: Record<string, string> = {
  cursor: "Cursor",
  code: "VS Code",
  "code-insiders": "VS Code Insiders",
  codium: "VSCodium",
  zed: "Zed",
  zeditor: "Zed",
  windsurf: "Windsurf",
  subl: "Sublime Text",
  nvim: "Neovim",
  vim: "Vim",
  vi: "Vim",
  hx: "Helix",
  helix: "Helix",
  emacs: "Emacs",
  emacsclient: "Emacs",
  micro: "Micro",
  nano: "nano",
  kate: "Kate",
  idea: "IntelliJ IDEA",
  webstorm: "WebStorm",
  pycharm: "PyCharm",
};

/** What to call the editor an editor command starts: "Cursor" for `/usr/bin/cursor --wait`. */
export function editorName(command: string): string | undefined {
  const [, quoted, bare] = /^\s*(?:["']([^"']+)["']|(\S+))/.exec(command) ?? [];
  const program = (quoted ?? bare)?.split(/[\\/]/).pop()?.replace(/\.(?:exe|cmd|bat)$/i, "");
  return program ? EDITOR_NAMES[program.toLowerCase()] ?? program : undefined;
}
