import { describe, expect, it, vi } from "vitest";
import { contextMenuTemplate } from "../src/main/context-menu.js";

const flags = { canCut: true, canCopy: false, canPaste: true, canSelectAll: true } as never;
const base = { isEditable: false, selectionText: "", linkURL: "", editFlags: flags };

describe("contextMenuTemplate", () => {
  it("offers editing in fields, following what Chromium allows", () => {
    const template = contextMenuTemplate({ ...base, isEditable: true }, () => undefined);
    expect(template.map((item) => item.role ?? item.type)).toEqual(["cut", "copy", "paste", "separator", "selectAll"]);
    expect(template.find((item) => item.role === "copy")?.enabled).toBe(false);
  });

  it("offers Copy over selected text, and nothing over nothing", () => {
    expect(contextMenuTemplate({ ...base, selectionText: "some reply" }, () => undefined)).toEqual([{ role: "copy" }]);
    expect(contextMenuTemplate({ ...base, selectionText: "  " }, () => undefined)).toEqual([]);
  });

  it("copies web links", () => {
    const copy = vi.fn();
    const template = contextMenuTemplate({ ...base, linkURL: "https://example.com/x" }, copy);
    expect(template).toHaveLength(1);
    template[0]?.click?.({} as never, undefined, {} as never);
    expect(copy).toHaveBeenCalledWith("https://example.com/x");
    expect(contextMenuTemplate({ ...base, linkURL: "file:///etc/passwd" }, copy)).toEqual([]);
  });
});
