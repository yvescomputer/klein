import { expect, it, vi } from "vitest";
import { serializePrompt, shownPath } from "../src/main/auto-permission/serializer.js";

// Windows path rules even on Linux CI, with one link that leads out of the project.
vi.mock("node:path", async () => (await vi.importActual<typeof import("node:path")>("node:path")).win32);
vi.mock("node:fs", () => ({ realpathSync: { native: (path: string) => path.replace("C:\\Users\\Alice\\project\\link", "D:\\Private") } }));

const home = "C:\\Users\\Alice";
const cwd = `${home}\\project`;

it("keeps Windows paths as they are, and shows where a link leads", () => {
  expect(shownPath("src\\a.ts", cwd, home)).toBe("src\\a.ts");
  expect(shownPath(`${home}\\.ssh\\config`, cwd, home)).toBe(`${home}\\.ssh\\config`);
  expect(shownPath("link\\a.txt", cwd, home)).toBe("D:\\Private\\a.txt");
  expect(shownPath("\\\\server\\share\\a.txt", cwd, home)).toBe("\\\\server\\share\\a.txt");
});

it("shows the model the edited file", () => {
  const text = serializePrompt({ id: "e", kind: "file_edit", title: "edit", changes: [{ path: `${home}\\.gitconfig`, kind: "modify" }] }, { cwd, homeDir: home, userMessages: ["fix it"], priorActions: [] });
  expect(text).toBe(`folder: ${cwd}\nhome: ${home}\nuser:\n> fix it\nrequest: file_edit\n| ${home}\\.gitconfig`);
});
