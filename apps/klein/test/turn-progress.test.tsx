// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangesCard } from "../src/renderer/diff.js";
import { ShowCallContext } from "../src/renderer/find-reveal.js";
import type { TimelineItem } from "../src/renderer/timeline.js";
import type { TestRun } from "../src/renderer/turn-result.js";
import { TurnWork } from "../src/renderer/ui/thread/work.js";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.useFakeTimers({ now: 100_000 });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const head = () => host.querySelector<HTMLButtonElement>(".turnwork-head")!;
const work = (props: Partial<Parameters<typeof TurnWork>[0]> = {}) =>
  act(() => root.render(<TurnWork running count={2} startedAt={88_000} endedAt={undefined} {...props}><p id="steps">steps</p></TurnWork>));

describe("a working turn's line", () => {
  it("says the step and what is done, with the steps folded behind it", () => {
    work({ step: "Running tests", facts: "3 files edited" });
    expect([...head().querySelectorAll("span")].map((e) => e.textContent)).toEqual(expect.arrayContaining(["Running tests", "3 files edited", "12s"]));
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("#steps")).toBeNull();
  });

  it("opens to the steps, tells the thread, and stays that way for the next turn", () => {
    const onOpen = vi.fn();
    work({ onOpen });
    act(() => head().click());
    expect(host.querySelector("#steps")).not.toBeNull();
    expect(onOpen).toHaveBeenLastCalledWith(true);
    act(() => root.render(null));
    work();
    expect(head().getAttribute("aria-expanded")).toBe("true");
    act(() => head().click());
    act(() => root.render(null));
    work();
    expect(head().getAttribute("aria-expanded")).toBe("false");
  });

  it("holds a finished step for a moment, then says it is working", () => {
    work({ step: "Running tests" });
    work({ step: undefined });
    expect(head().textContent).toContain("Running tests");
    act(() => vi.advanceTimersByTime(800));
    expect(head().textContent).toContain("Working…");
  });

  it("opens for an approval and says it waits", () => {
    work({ step: "Running tests", awaiting: true });
    expect(head().textContent).toContain("Waiting for you");
    expect(host.querySelector("#steps")).not.toBeNull();
  });

  it("folds to how long it took", () => {
    work({ running: false, endedAt: 148_000, facts: "2 agents" });
    expect(head().textContent).toContain("Worked for 1m2 agents");
    expect(host.querySelector("#steps")).toBeNull();
  });
});

describe("a finished turn's changes", () => {
  type Changes = Extract<TimelineItem, { kind: "changes" }>;
  const card = (paths: string[], extra: Partial<Changes> = {}): Changes => ({
    kind: "changes", id: "c", turnId: "t", source: "git", restorable: true, ...extra,
    files: paths.map((path) => ({ path, status: "modified" as const, additions: 1, deletions: 1, patch: "" })),
  });
  const run: TestRun = { outcome: "passed", counts: { passed: 14, failed: 0 }, stale: false, itemId: "x", chain: ["turn:u", "tool:x"] };
  const show = vi.fn();
  const draw = (item: Changes, tests?: TestRun | null, onRestore = vi.fn()) => {
    act(() => root.render(
      <ShowCallContext.Provider value={show}>
        <ChangesCard item={item} latest onRestore={onRestore} onReview={() => undefined} {...(tests !== undefined ? { tests } : {})} />
      </ShowCallContext.Provider>,
    ));
    return onRestore;
  };
  const buttons = () => [...host.querySelectorAll(".changes-actions button")].map((button) => button.textContent);

  it("says how the tests went and opens the run it rests on", () => {
    draw(card(["src/a.ts", "src/b.ts"]), run);
    expect(host.querySelector(".changes-title")!.textContent).toBe("2 files changed");
    const tests = host.querySelector<HTMLElement>("button.changes-tests")!;
    expect([tests.textContent, tests.dataset["tone"]]).toEqual(["14 tests passed", "good"]);
    act(() => tests.click());
    expect(show).toHaveBeenCalledWith(["turn:u", "tool:x"], "x");
    expect(buttons()).toEqual(["Review changes", "Undo"]);
  });

  it("says when it saw no tests, only for files that could have some and when it saw every step", () => {
    draw(card(["src/a.ts"]), null);
    expect(host.querySelector("span.changes-tests")!.textContent).toBe("No test run seen");
    draw(card(["README.md"]), null);
    expect(host.querySelector(".changes-tests")).toBeNull();
    draw(card(["src/a.ts"]));
    expect(host.querySelector(".changes-tests")).toBeNull();
  });

  it("offers Undo only with a checkpoint, and drops the result once undone", () => {
    draw(card(["src/a.ts"], { source: "agent", restorable: false }), run);
    expect(buttons()).toEqual(["Review changes"]);
    draw(card(["src/a.ts"], { reverted: true }), run);
    expect(host.querySelector(".changes-title")!.textContent).toBe("Reverted 1 file");
    expect(host.querySelector(".changes-tests")).toBeNull();
    expect(buttons()).toEqual(["Review changes"]);
  });
});
