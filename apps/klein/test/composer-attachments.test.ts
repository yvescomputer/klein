import { describe, expect, it } from "vitest";
import type { Attachment } from "../src/shared/ipc.js";
import {
  droppedFiles,
  errorText,
  foldersElsewhere,
  folderText,
  looksAttached,
  partitionDuplicates,
  pasteIntent,
  planAdoption,
  stageFiles,
} from "../src/renderer/composer-attachments.js";
import { fileUriPaths } from "../src/shared/file-uris.js";

/** Just enough of a paste event's DataTransfer. */
function clipboard(data: Record<string, string>, files: File[] = []) {
  return {
    files: files as unknown as FileList,
    items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })) as unknown as DataTransferItemList,
    getData: (type: string) => data[type] ?? "",
  };
}

const png = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
const pdf = new File([new Uint8Array([4])], "notes.pdf", { type: "application/pdf" });

describe("pasteIntent", () => {
  it("pastes plain text as text", () => {
    expect(pasteIntent(clipboard({ "text/plain": "hello" }))).toEqual({ kind: "text" });
    expect(pasteIntent(null)).toEqual({ kind: "text" });
  });

  it("attaches a screenshot", () => {
    expect(pasteIntent(clipboard({}, [png]))).toEqual({ kind: "files", files: [png] });
  });

  it("pastes the text of spreadsheet cells, not the picture of them", () => {
    const cells = clipboard({ "text/plain": "a\tb\n1\t2", "text/html": "<table>…</table>" }, [png]);
    expect(pasteIntent(cells)).toEqual({ kind: "text" });
  });

  it("attaches an image copied from a browser, which brings only its address", () => {
    const copied = clipboard({ "text/plain": "https://example.com/cat.png", "text/html": "<img src=…>" }, [png]);
    expect(pasteIntent(copied)).toEqual({ kind: "files", files: [png] });
  });

  it("attaches files copied in a file manager", () => {
    const copied = clipboard({ "text/uri-list": "file:///home/me/notes.pdf", "text/plain": "/home/me/notes.pdf" }, [pdf]);
    expect(pasteIntent(copied)).toEqual({ kind: "files", files: [pdf] });
    const image = clipboard({ "text/uri-list": "file:///home/me/image.png", "text/plain": "/home/me/image.png" }, [png]);
    expect(pasteIntent(image)).toEqual({ kind: "files", files: [png] });
  });

  it("falls back to the paths when the copy carries no bytes", () => {
    const copied = clipboard({ "text/uri-list": "file:///home/me/my%20notes.pdf\r\nfile:///home/me/b.txt" });
    expect(pasteIntent(copied)).toEqual({ kind: "paths", paths: ["/home/me/my notes.pdf", "/home/me/b.txt"] });
  });

  it("leaves web links alone", () => {
    expect(pasteIntent(clipboard({ "text/uri-list": "https://example.com", "text/plain": "https://example.com" })))
      .toEqual({ kind: "text" });
  });
});

describe("fileUriPaths", () => {
  it("keeps only local file URIs", () => {
    const list = ["# copied", "file:///a/b.txt", "file://localhost/c.txt", "file://server/share.txt", "https://x.y/z", "", "file:///C:/notes.txt"].join("\n");
    expect(fileUriPaths(list)).toEqual(["/a/b.txt", "/c.txt", "C:/notes.txt"]);
  });

  it("skips malformed escapes", () => {
    expect(fileUriPaths("file:///a/%E0%A4%A.txt\nfile:///ok.txt")).toEqual(["/ok.txt"]);
  });
});

const attachment = (path: string, digest?: string): Attachment => ({
  id: path,
  name: "image.png",
  path,
  previewUrl: "",
  kind: "image",
  mimeType: "image/png",
  size: 3,
  ...(digest !== undefined ? { digest } : {}),
});

describe("partitionDuplicates", () => {
  it("drops copies of attached files and repeats within the batch", () => {
    const existing = [attachment("/s/1.png", "aaa")];
    const incoming = [attachment("/s/2.png", "aaa"), attachment("/s/3.png", "bbb"), attachment("/s/4.png", "bbb")];
    const { fresh, duplicates } = partitionDuplicates(existing, incoming);
    expect(fresh.map((entry) => entry.path)).toEqual(["/s/3.png"]);
    expect(duplicates.map((entry) => entry.path)).toEqual(["/s/2.png", "/s/4.png"]);
  });

  it("compares paths when a digest is missing", () => {
    const { fresh } = partitionDuplicates([attachment("/s/1.png")], [attachment("/s/1.png"), attachment("/s/2.png")]);
    expect(fresh.map((entry) => entry.path)).toEqual(["/s/2.png"]);
  });
});

describe("planAdoption", () => {
  it("says nothing when a cancelled dialog brings nothing", () => {
    expect(planAdoption([attachment("/s/1.png", "aaa")], [])).toEqual({ keep: [], discard: [] });
  });

  it("notes, not errors, a file that is already attached", () => {
    const plan = planAdoption([attachment("/s/1.png", "aaa")], [attachment("/s/2.png", "aaa")]);
    expect(plan.keep).toEqual([]);
    expect(plan.discard.map((entry) => entry.path)).toEqual(["/s/2.png"]);
    expect(plan.notice).toEqual({ message: "That file is already attached.", tone: "note" });
  });

  it("throws the whole batch away when it would go over the limit", () => {
    const existing = Array.from({ length: 8 }, (_, index) => attachment(`/s/${index}.png`, `d${index}`));
    const plan = planAdoption(existing, [attachment("/s/new.png", "new"), attachment("/s/again.png", "d0")]);
    expect(plan.keep).toEqual([]);
    expect(plan.discard.map((entry) => entry.path)).toEqual(["/s/new.png", "/s/again.png"]);
    expect(plan.notice?.tone).toBe("error");
  });

  it("keeps new files and drops the copies quietly", () => {
    const plan = planAdoption([attachment("/s/1.png", "aaa")], [attachment("/s/2.png", "aaa"), attachment("/s/3.png", "bbb")]);
    expect(plan.keep.map((entry) => entry.path)).toEqual(["/s/3.png"]);
    expect(plan.discard.map((entry) => entry.path)).toEqual(["/s/2.png"]);
    expect(plan.notice).toBeUndefined();
  });
});

describe("looksAttached", () => {
  it("matches a file by name and size before it is staged", () => {
    const existing = [attachment("/s/1.png")];
    expect(looksAttached(new File([new Uint8Array([1, 2, 3])], "image.png"), existing)).toBe(true);
    expect(looksAttached(new File([new Uint8Array([1, 2])], "image.png"), existing)).toBe(false);
    expect(looksAttached(new File([new Uint8Array([1, 2, 3])], "other.png"), existing)).toBe(false);
  });
});

describe("errorText", () => {
  it("strips Electron's IPC prefix", () => {
    expect(errorText(new Error("Error invoking remote method 'attachments:pick': Error: pi does not accept attachments.")))
      .toBe("pi does not accept attachments.");
    expect(errorText(new Error("Error invoking remote method 'x': TypeError: bad"))).toBe("bad");
    expect(errorText("plain")).toBe("plain");
  });
});

describe("droppedFiles", () => {
  const entry = (file: File | null, folder?: string) => ({
    kind: "file",
    getAsFile: () => file,
    webkitGetAsEntry: () => (folder !== undefined ? { isDirectory: true, name: folder } : { isDirectory: false, name: file?.name ?? "" }),
  }) as unknown as DataTransferItem;

  it("keeps folders apart from the files dropped with them", () => {
    const text = { kind: "string", getAsFile: () => null, webkitGetAsEntry: () => null } as unknown as DataTransferItem;
    const src = new File([], "src");
    const items = [entry(png), entry(src, "src"), text, entry(pdf)];
    expect(droppedFiles({ items })).toEqual({ files: [png, pdf], folders: [src] });
  });

  it("mentions a folder of the chat's, and gives the full path of one elsewhere", () => {
    expect(folderText({ path: "src/", inside: true })).toEqual({
      text: "@src/", mention: { mention: "file", label: "src/", path: "src/", directory: true },
    });
    expect(folderText({ path: "brand assets/", inside: true })).toEqual({
      text: '@"brand assets/"', mention: { mention: "file", label: '"brand assets/"', path: "brand assets/", directory: true },
    });
    expect(folderText({ path: "/shared/specs/", inside: false })).toEqual({ text: '"/shared/specs/"' });
    expect(folderText({ path: "/shared/old specs/", inside: false })).toEqual({ text: '"/shared/old specs/"' });
  });

  it("says why a folder can't go to a chat on another machine", () => {
    expect(foldersElsewhere([{ name: "src" }]).message)
      .toBe("src is a folder on this computer, and this chat runs on another machine. Drop its files instead.");
    expect(foldersElsewhere([{ name: "a" }, { name: "b" }]).message)
      .toBe("Those folders are on this computer, and this chat runs on another machine. Drop their files instead.");
  });
});

describe("stageFiles", () => {
  it("says a file couldn't be read rather than blaming permissions", async () => {
    const folder = {
      name: "Pictures",
      size: 6800,
      type: "",
      arrayBuffer: () => Promise.reject(new Error("The requested file could not be read, typically due to permission problems")),
    } as unknown as File;
    const result = await stageFiles({ draftId: "draft-tab-1" }, [folder], []);
    expect(result).toEqual({ attachments: [], notice: { message: "Couldn't read Pictures.", tone: "error" } });
  });

  it("enforces a remote server's smaller maxUploadBytes cap", async () => {
    const big = new File([new Uint8Array(2048)], "diagram.png", { type: "image/png" });
    const result = await stageFiles({ sessionId: "s1" }, [big], [], 1024);
    expect(result).toEqual({
      attachments: [],
      notice: { message: "diagram.png is larger than 1 KB.", tone: "error" },
    });
  });
});
