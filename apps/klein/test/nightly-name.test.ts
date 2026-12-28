import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const main = readFileSync(new URL("../src/main/main.ts", import.meta.url), "utf8");

// Electron names the safeStorage key after the app at `ready`. A rename before
// that gives nightlies an empty key, and every saved token and certificate is lost.
it("renames nightly builds only once Electron has picked the keyring entry", () => {
  const renames = main.split(/\r?\n/).filter((line) => line.includes("app.setName("));
  expect(renames).toEqual([
    'if (nightly) void app.whenReady().then(() => app.setName("Klein (Nightly)"));',
  ]);
  // Ready callbacks run in order: the name is set before anything is shown.
  expect(main.indexOf("app.setName(")).toBeLessThan(main.indexOf("app.whenReady().then(startUp)"));
});
