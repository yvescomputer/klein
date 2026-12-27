import { expect, it, vi } from "vitest";
import { macUpdateItem } from "../src/main/update-menu.js";
import type { UpdateStatus } from "../src/shared/ipc.js";

it.each([
  ["1.1.0", "Stable 1.1.0"],
  ["1.1.0-next.8", "Nightly 1.1.0-next.8"],
])("reports the local version for a Help check on %s", async (version, detail) => {
  const show = vi.fn();
  const check = vi.fn().mockResolvedValue({ state: "current" });
  const item = macUpdateItem(version, { status: { state: "idle" }, check }, vi.fn(), show);
  expect(item?.label).toBe("Check for Updates…");
  expect(check).not.toHaveBeenCalled();
  await item?.click();
  expect(check).toHaveBeenCalledOnce();
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: "Klein is up to date", detail }));
});

it("only offers to restart after verification and ignores busy clicks", async () => {
  const check = vi.fn();
  const restart = vi.fn();
  const item = (status: UpdateStatus) => macUpdateItem("1.1.0-next.8", { status, check }, restart, vi.fn());
  expect(item({ state: "unsupported" })).toBeNull();
  const downloading = item({ state: "downloading", version: "1.1.0-next.9" });
  expect(downloading?.enabled).toBe(false);
  await downloading?.click();
  expect(check).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
  const ready = item({ state: "ready", version: "1.1.0-next.9" });
  expect(ready?.label).toBe("Restart to Update to 1.1.0-next.9");
  await ready?.click();
  expect(restart).toHaveBeenCalledOnce();
});
