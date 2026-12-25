import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";

/**
 * The right-click menu for text: editing roles in fields, Copy over a
 * selection, Copy Link over a link. Empty when there is nothing to offer, so
 * no menu shows. Tabs and project chips draw their own menus and prevent the
 * native one.
 */
export function contextMenuTemplate(
  params: Pick<ContextMenuParams, "isEditable" | "selectionText" | "linkURL" | "editFlags">,
  copyLink: (url: string) => void,
): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [];
  if (params.isEditable) {
    template.push(
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    );
  } else if (params.selectionText.trim()) {
    template.push({ role: "copy" });
  }
  if (/^https?:\/\//.test(params.linkURL)) {
    if (template.length > 0) template.push({ type: "separator" });
    template.push({ label: "Copy Link", click: () => copyLink(params.linkURL) });
  }
  return template;
}
