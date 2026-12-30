// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AutoNote, autoModelNote } from "../src/renderer/auto-note.js";
import type { AutoModelState } from "../src/shared/ipc.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("says why Auto asks only while its model is missing", async () => {
  let tell!: (state: AutoModelState) => void;
  window.klein = {
    autoModelState: vi.fn(async () => ({ state: "downloading", percent: 12 })),
    onAutoModelState: (listener: typeof tell) => { tell = listener; return () => undefined; },
  } as unknown as typeof window.klein;
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<AutoNote />));
  expect(document.body.textContent).toBe("Auto asks about everything until its model is downloaded: 12% of 578 MB.");
  act(() => tell({ state: "failed" }));
  expect(document.body.textContent).toContain("couldn’t be downloaded");
  act(() => tell({ state: "ready" }));
  expect(document.body.textContent).toBe("");
  expect(autoModelNote({ state: "missing" })).toBeUndefined();
  act(() => root.unmount());
});
