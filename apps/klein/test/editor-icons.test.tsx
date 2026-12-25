import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { editorIcon } from "../src/renderer/editor-icons.js";
import { CodeXml } from "../src/renderer/icons/index.js";
import { actionIcon } from "../src/renderer/menu-icons.js";
import { editorName } from "../src/shared/editors.js";

describe("editor logos", () => {
  it("has one for the editors Klein knows, however they are started", () => {
    for (const command of ["cursor", "code", "code-insiders", "codium", "zeditor", "windsurf", "subl", "/usr/bin/nvim", "vi", "hx", "emacsclient -n", "idea", "webstorm", "pycharm"]) {
      expect(editorIcon(editorName(command)!), command).toBeDefined();
    }
  });

  it("goes with the action that opens the editor, and leaves the others alone", () => {
    expect(actionIcon("Open in Neovim")).toBe(editorIcon("Neovim"));
    expect(actionIcon("Open in editor")).toBe(CodeXml);
    expect(actionIcon("Open in nano")).toBe(CodeXml);
    expect(actionIcon("Open in constructor")).toBe(CodeXml);
    expect(actionIcon("Open in your browser")).not.toBe(CodeXml);
  });

  it("keeps two logos' gradients apart on one page", () => {
    const Neovim = editorIcon("Neovim")!, PyCharm = editorIcon("PyCharm")!;
    const html = renderToStaticMarkup(<><Neovim size={14} /><Neovim size={16} /><PyCharm /></>);
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]!);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, id] of html.matchAll(/url\(#([^)]+)\)/g)) {
      expect(ids).toContain(id);
      expect(id).toMatch(/^\w+$/);
    }
  });
});
