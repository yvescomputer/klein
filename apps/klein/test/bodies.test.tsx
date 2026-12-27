// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWholeItems } from "../src/renderer/bodies.js";
import { ChangesCard } from "../src/renderer/diff.js";
import { WorkEntry } from "../src/renderer/items.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import { lighten, type Body } from "../src/shared/timeline-rows.js";

type Tool = Extract<TimelineItem, { kind: "tool" }>;
type Changes = Extract<TimelineItem, { kind: "changes" }>;

let host: HTMLElement, root: Root;
let stored: Map<number, Body>;
const read = vi.fn(async (ids: number[]) => new Map(ids.flatMap((id) => (stored.has(id) ? [[id, stored.get(id)!] as const] : []))));
let nextBody = 1;
/** The item as a window loads it. */
const light = <T extends TimelineItem>(item: T): T =>
  lighten(item, (body) => (stored.set((nextBody += 1), body), nextBody), () => undefined) as T;
const output = `${"line\n".repeat(200)}the last line`;
const tool = (id: string, text = output): Tool =>
  ({ kind: "tool", id, toolId: id, name: "Bash", toolKind: "shell", input: { command: "pnpm test" }, output: text, status: "success" });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  Object.assign(window, { klein: { timelineBodies: read } });
  stored = new Map();
  read.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reads a row's output when it is opened, and not before", async () => {
  const item = light(tool("a"));
  expect(item.output.length).toBeLessThanOrEqual(200);
  act(() => root.render(<WorkEntry item={item} />));
  await settle();
  expect(read).not.toHaveBeenCalled();
  click(".work-entry-row");
  await settle();
  expect(host.querySelector(".tool-output")!.textContent).toContain("the last line");
  expect(read).toHaveBeenCalledTimes(1);
});

it("asks once for rows wanted together", async () => {
  const items = ["b", "c", "d"].map((id) => light(tool(id)));
  act(() => root.render(<>{items.map((item) => <WorkEntry item={item} key={item.id} />)}</>));
  act(() => host.querySelectorAll<HTMLElement>(".work-entry-row").forEach((row) => row.click()));
  await settle();
  expect(read.mock.calls.map(([ids]) => ids.length)).toEqual([3]);
  expect(host.querySelectorAll(".tool-output")).toHaveLength(3);
});

it.each(["gone", "unreadable"])("shows what the row has when the rest is %s", async (how) => {
  const item = light(tool(`e-${how}`));
  if (how === "gone") stored.clear();
  else read.mockRejectedValueOnce(new Error("The disk is gone."));
  act(() => root.render(<WorkEntry item={item} />));
  click(".work-entry-row");
  await settle();
  expect(host.querySelector(".tool-output")!.textContent).toBe(item.output);
});

it("reads a diff when its card is opened", async () => {
  const patch = "@@ -1,200 +1,200 @@\n" + Array.from({ length: 200 }, (_, i) => `-old ${i}\n+new ${i}\n`).join("");
  const item = light<Changes>({ kind: "changes", id: "f", turnId: "t", source: "git", restorable: false, files: [{ path: "a.ts", status: "modified", additions: 200, deletions: 200, patch }] });
  act(() => root.render(<ChangesCard item={item} latest />));
  expect(host.textContent).toContain("1 file");
  expect(read).not.toHaveBeenCalled();
  click(".changes-toggle");
  await settle();
  click(".changes-files button");
  await settle();
  expect(host.querySelector(".changes-files")!.textContent).toContain("new 199");
});

it("gives find every text, nested ones too, and lets go of them after", async () => {
  const agent = light({ kind: "subagent", id: "g", name: "Helper", status: "success", items: [tool("h")] } as unknown as TimelineItem);
  const items = [light(tool("i")), agent, { kind: "user", id: "j", text: "Hi" } as TimelineItem];
  let seen: ReturnType<typeof useWholeItems> | undefined;
  const Probe = ({ wanted, list }: { wanted: boolean; list: TimelineItem[] }) => {
    seen = useWholeItems(list, wanted);
    return null;
  };
  act(() => root.render(<Probe list={items} wanted={false} />));
  expect(seen).toEqual({ items, ready: true });
  act(() => root.render(<Probe list={items} wanted />));
  expect(seen!.ready).toBe(false);
  await settle();
  expect(seen!.ready).toBe(true);
  expect((seen!.items[0] as Tool).output).toBe(output);
  expect(((seen!.items[1] as unknown as { items: Tool[] }).items[0]!).output).toBe(output);
  // A row that didn't change stays the same object while the chat grows.
  const before = seen!.items[0];
  act(() => root.render(<Probe list={[...items, { kind: "user", id: "k", text: "More" } as TimelineItem]} wanted />));
  expect(seen!.items[0]).toBe(before);
  act(() => root.render(<Probe list={items} wanted={false} />));
  expect(seen!.items).toBe(items);
  expect(read).toHaveBeenCalledTimes(1);
});
