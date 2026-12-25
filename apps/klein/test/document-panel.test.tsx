// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDocumentHost } from "../src/renderer/document-host.js";
import { chatDocument, setChatDocument } from "../src/renderer/document-links.js";
import { DocumentPane } from "../src/renderer/document-pane.js";
import { draftTab, type Tab } from "../src/renderer/state.js";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("keeps document requests, late replies and closing a document scoped to the owning tab", () => {
  const a = draftTab("shared", "local");
  const b = draftTab("shared", "local");
  let host: ReturnType<typeof useDocumentHost>;
  function Panel({ tab }: { tab: Tab }) {
    host = useDocumentHost({
      activeTab: tab, tabIdsKey: [a.id, b.id].join("\n"), shown: true,
      current: () => ({ tab, target: null, folder: undefined }),
      show: vi.fn(), updateTab: vi.fn(),
    });
    return null;
  }
  const select = (tab: Tab) => act(() => root.render(<Panel tab={tab} />));
  select(a);
  act(() => host.open("a.pdf", { projectId: "shared" }, 6));
  const finishA = host!.resolved;
  select(b);
  expect(host!.request).toBeNull();
  act(() => host.open("b.pdf", { projectId: "shared" }));
  act(() => host.resolved("/b.pdf"));
  act(() => finishA("/a.pdf"));
  expect(host!.request?.path).toBe("/b.pdf");
  select({ ...a, chatId: "saved-a" });
  expect(host!.request?.path).toBe("/a.pdf");
  expect(host!.request?.page).toBeUndefined();
  expect(chatDocument("saved-a")).toBe("/a.pdf");
  act(() => host.close());
  expect(host!.request).toBeNull();
  expect(chatDocument("saved-a")).toBeUndefined();
  select(b);
  expect(host!.request?.path).toBe("/b.pdf");
  setChatDocument("other", "/other.pdf");
  select({ ...a, chatId: "other" });
  expect(host!.request?.path).toBe("/other.pdf");
});

it("clears an old filter when switching to a folder with too few files for a search box", async () => {
  const many = Array.from({ length: 12 }, (_, i) => `doc${i}.pdf`);
  vi.stubGlobal("klein", { listDocuments: vi.fn().mockResolvedValueOnce(many).mockResolvedValueOnce(["other.pdf"]) });
  const render = (projectId: string) => act(async () => {
    root.render(<DocumentPane request={null} target={{ projectId }} onResolved={vi.fn()} onAsk={vi.fn()}
      onOpen={vi.fn()} onCloseDocument={vi.fn()} onOpenExternally={vi.fn()} />);
  });
  await render("first");
  const input = container.querySelector("input")!;
  const filter = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  filter("missing");
  expect(container.textContent).toContain("No matching documents");
  act(() => container.querySelector<HTMLButtonElement>(".document-list-empty button")!.click());
  expect(container.querySelectorAll(".document-list-row")).toHaveLength(12);
  filter("doc10");
  expect(container.querySelectorAll(".document-list-row")).toHaveLength(1);
  await render("second");
  expect(container.querySelector("input")).toBeNull();
  expect(container.textContent).toContain("other.pdf");
});
