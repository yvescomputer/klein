// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { remotePath } from "../src/renderer/document-links.js";
import { Markdown, OpenFileContext } from "../src/renderer/items.js";
import { RemoteFiles } from "../src/renderer/remote-files.js";
import { RemoteChatContext } from "../src/renderer/visualizations.js";

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("finds a linked file in the folder the chat works in, on any system", () => {
  expect(remotePath("./src/a.ts:42:7", "/home/sam/site")).toBe("src/a.ts");
  expect(remotePath("/home/sam/site/docs/plan.pdf#page=3", "/home/sam/site/")).toBe("docs/plan.pdf");
  expect(remotePath("/home/sam/site-old/a.ts", "/home/sam/site")).toBe("/home/sam/site-old/a.ts");
  expect(remotePath("c:\\Work\\site\\src\\a.ts:9", "C:\\work\\site")).toBe("src/a.ts");
});

it("opens a file link of a chat on another computer, and offers only what works from here", async () => {
  const open = vi.fn();
  await act(async () => root.render(
    <RemoteChatContext.Provider value="chat"><OpenFileContext.Provider value={open}>
      <Markdown text="See [the notes](docs/notes.md)." />
    </OpenFileContext.Provider></RemoteChatContext.Provider>,
  ));
  const link = host.querySelector<HTMLElement>("a[data-file]")!;
  expect(link.closest('[data-files="off"]')).toBeNull();
  act(() => link.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("docs/notes.md");
  act(() => { link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); });
  expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(["Open", "Copy path"]);
});

it("shows the file a link asked for, then its folder, and says when it is outside the chat's", async () => {
  const call = vi.fn(async (action: string, _params: { path: string }) => action === "files"
    ? { entries: [{ name: "notes.md", folder: false }], truncated: false }
    : { size: 7, text: "Example", truncated: false });
  vi.stubGlobal("klein", { machines: { call } });
  const opened = vi.fn();
  const show = (path?: string) => act(async () => root.render(
    <RemoteFiles chatId="chat" refreshKey={0} open={path === undefined ? undefined : { path }} onOpened={opened} />,
  ));
  await show("docs/notes.md");
  expect(call.mock.calls).toEqual([["file", { chatId: "chat", path: "docs/notes.md" }]]);
  expect(opened).toHaveBeenCalledOnce();
  expect(host.querySelector(".mc-log")?.textContent).toBe("Example");
  await show();
  expect(host.querySelector(".mc-log")?.textContent).toBe("Example");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close file preview"]')!.click());
  expect(call).toHaveBeenLastCalledWith("files", { chatId: "chat", path: "docs" });
  call.mockClear();
  await show("/tmp/report.md");
  expect(call).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("outside the chat's folder");
});
