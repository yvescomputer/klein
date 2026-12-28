// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UpdateNews } from "../src/renderer/update-status.js";
import type { UpdateStatus } from "../src/shared/ipc.js";

let mount: HTMLDivElement;
let root: Root;
let emit: (status: UpdateStatus) => void;
const onShow = vi.fn();
const off = vi.fn();
const button = () => mount.querySelector("button");

async function render(update: UpdateStatus): Promise<void> {
  vi.stubGlobal("klein", {
    about: async () => ({ version: "1.0.0", electron: "1", update }),
    onUpdateStatus: (listener: typeof emit) => {
      emit = (status) => act(() => listener(status));
      return off;
    },
  });
  await act(async () => root.render(<UpdateNews onShow={onShow} />));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
});
afterEach(() => {
  act(() => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("follows a download from its first byte to the installer, and opens Settings", async () => {
  await render({ state: "idle" });
  expect(button()).toBeNull();
  emit({ state: "checking" });
  expect(button()).toBeNull();
  emit({ state: "downloading", version: "1.1.0" });
  expect(button()?.textContent).toBe("Updating…");
  emit({ state: "downloading", version: "1.1.0", percent: 43 });
  expect(button()?.textContent).toBe("Updating 43%");
  expect(button()?.getAttribute("aria-label")).toBe("Downloading 1.1.0, 43%");
  act(() => button()!.click());
  expect(onShow).toHaveBeenCalledOnce();
  emit({ state: "downloading", version: "1.1.0", percent: 100 });
  expect(button()?.textContent).toBe("Preparing update…");
  emit({ state: "ready", version: "1.1.0" });
  expect(button()).toBeNull();
});

it("keeps a failure to Settings while Klein is still retrying", async () => {
  await render({ state: "error", error: "Couldn’t check.", retryAt: 5 });
  expect(button()).toBeNull();
  emit({ state: "error", error: "Couldn’t check." });
  expect(button()?.textContent).toBe("Couldn’t update");
  expect(button()?.title).toBe("Couldn’t check.");
});

it("picks up a download already running when the window reloads", async () => {
  await render({ state: "downloading", version: "1.1.0", percent: 7 });
  expect(button()?.textContent).toBe("Updating 7%");
});
