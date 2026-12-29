// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gitMock = {
  git: vi.fn(),
  repoRoot: vi.fn(),
};

vi.mock("../src/main/git.js", () => ({
  git: (...args: unknown[]) => gitMock.git(...args),
  repoRoot: (...args: unknown[]) => gitMock.repoRoot(...args),
}));

import { clearFinderCache, findDocuments, findFiles, listFolderFiles } from "../src/main/finder.js";
import { FilesSurface, filterPaths } from "../src/renderer/panel-files.js";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  clearFinderCache();
  gitMock.git.mockReset();
  gitMock.repoRoot.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("100k-file @ search and Files tree", () => {
  it("finds files past 60,000 in @ search, Files listing, and document discovery", async () => {
    const files: string[] = [];
    for (let i = 0; i < 100_000; i += 1) {
      files.push(`pkg-${String(Math.floor(i / 5000)).padStart(2, "0")}/file-${String(i).padStart(6, "0")}.ts`);
    }
    files.push("zzz-late/target-needle.ts", "zzz-late/guide.pdf");

    gitMock.repoRoot.mockResolvedValue("/fake/repo");
    gitMock.git.mockImplementation(async (_dir: string, args: string[]) => {
      if (args.includes("--deleted")) return "";
      return `${files.join("\0")}\0`;
    });

    const listed = await listFolderFiles("/fake/repo");
    expect(listed.truncated).toBe(false);
    expect(listed.files).toHaveLength(100_002);

    const hits = await findFiles("/fake/repo", "target-needle", 40);
    expect(hits.some((hit) => hit.path === "zzz-late/target-needle.ts")).toBe(true);

    const docs = await findDocuments("/fake/repo");
    expect(docs).toContain("zzz-late/guide.pdf");
  });

  it("virtualizes large expanded folders in FilesSurface while preserving keyboard navigation and ranking", async () => {
    const files = Array.from({ length: 5_000 }, (_, i) => `big-dir/file_${String(i).padStart(4, "0")}.ts`);
    files.push("readme.md");
    vi.stubGlobal("klein", {
      listAllFiles: vi.fn().mockResolvedValue({ files, truncated: false }),
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 480 });

    await act(async () => {
      root.render(<FilesSurface target={{ projectId: "demo" }} refreshKey={0} selected={null} onOpen={vi.fn()} />);
    });

    // Expand the 5,000-file folder.
    const folderRow = host.querySelector<HTMLElement>('.files-row[aria-expanded="false"]')!;
    expect(folderRow.textContent).toContain("big-dir");
    act(() => folderRow.click());

    // Only the visible window + overscan should be mounted, not all 5,002 rows.
    const mounted = host.querySelectorAll(".files-row");
    expect(mounted.length).toBeGreaterThan(20);
    expect(mounted.length).toBeLessThan(120);

    // Pressing End jumps to and focuses the last row in the tree.
    act(() => folderRow.focus());
    act(() => {
      folderRow.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement?.getAttribute("title")).toBe("readme.md");

    // filterPaths preserves exact ranking (filename match before path match, shorter path first).
    expect(filterPaths(["dir/foo/bar.ts", "other/foobar.ts", "foo.ts"], "foo")).toEqual([
      "foo.ts",
      "other/foobar.ts",
      "dir/foo/bar.ts",
    ]);
  });
});
