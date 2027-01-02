// Draws the samples with Klein's own components, for reference.mjs to measure.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Markdown, OpenFileContext } from "../../../../src/renderer/items.js";
import { DiffView, FileDiffRow } from "../../../../src/renderer/diff.js";

const show = (node: React.ReactNode, width: number) => {
  document.documentElement.style.overflow = "auto";
  const host = document.getElementById("root")!;
  host.replaceChildren();
  const box = document.createElement("div");
  box.style.cssText = `position:absolute;left:0;top:0;width:${width}px;user-select:text`;
  host.append(box);
  flushSync(() => createRoot(box).render(node));
};
Object.assign(window, {
  showMarkdown: (md: string, width: number, cls = "msg-assistant", streaming = false) =>
    show(<OpenFileContext.Provider value={() => undefined}><div className={cls}><Markdown text={md} streaming={streaming} /></div></OpenFileContext.Provider>, width),
  showDiff: (patch: string, width: number, numbered: boolean) => show(<div className="changes"><DiffView patch={patch} numbered={numbered} /></div>, width),
  showFile: (file: any, width: number) => show(<div className="changes changes-inline"><div className="changes-files"><FileDiffRow file={file} defaultOpen onOpenFile={() => undefined} /></div></div>, width),
});
