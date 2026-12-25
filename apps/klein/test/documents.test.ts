import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { documentPath, hasPdfHeader, htmlDocument, readDocument } from "../src/main/documents.js";
import { findDocuments } from "../src/main/finder.js";
import { linkTarget, markdownBlocks } from "../src/renderer/markdown.js";
import { documentPanelDefault, paneLayout } from "../src/renderer/pane-widths.js";
import { PDF_PAGE_LINK_INSTRUCTIONS, VIZ_INSTRUCTIONS } from "../src/visualize-mcp/tools.js";
import {
  chatDocument,
  setChatDocument,
  documentLabel,
  documentLink,
  findMatches,
  passageQuote,
  pdfMentions,
  recallPlace,
  regionBetween,
  regionFileName,
  regionQuote,
  rememberPlace,
  repairText,
  stepZoom,
  withoutPage,
} from "../src/renderer/document-links.js";

const PDF = new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

describe("documentPath", () => {
  // Markdown links use slashes, while the resolved file uses the host's drive and separators.
  const root = resolve("/");
  const home = join(root, "home", "student");
  const repo = join(root, "repo");
  it("takes absolute, home and folder-relative PDFs", () => {
    expect(documentPath(undefined, "/uni/slides.pdf", home)).toBe(join(root, "uni", "slides.pdf"));
    expect(documentPath(undefined, "~/uni/Slides.PDF", home)).toBe(join(home, "uni", "Slides.PDF"));
    expect(documentPath(repo, "lectures/w3.pdf", home)).toBe(join(repo, "lectures", "w3.pdf"));
    expect(documentPath(repo, "../notes/w3.pdf", home)).toBe(join(root, "notes", "w3.pdf"));
  });

  it("handles HTML links, keeping source line references and other formats out of the pane", () => {
    expect(documentPath(repo, "./review.html", home)).toBe(join(repo, "review.html"));
    expect(documentPath(undefined, "~/Review.HTM", home)).toBe(join(home, "Review.HTM"));
    expect(documentPath(repo, "//host/file.html", home)).toBeNull();
    expect(documentLink("./Review.HTML")).toEqual({ path: "./Review.HTML" });
    expect(documentLink("file.htm")).toEqual({ path: "file.htm" });
    expect(documentLink("file.html:42")).toBeNull();
    expect(documentLink("file.html.txt")).toBeNull();
    expect(linkTarget("https://example.com/test.html")).toBeNull();
    expect(markdownBlocks("[View review](./review.html) or `notes.htm`", false).join("")).toContain('data-file="./review.html"');
    expect(markdownBlocks("`notes.htm`", false).join("")).toContain('data-file="notes.htm"');
  });

  it("refuses unsupported formats, a relative path with no folder, and other computers", () => {
    expect(documentPath(repo, "/etc/passwd", home)).toBeNull();
    expect(documentPath(repo, "secrets.pdf.txt", home)).toBeNull();
    expect(documentPath(undefined, "slides.pdf", home)).toBeNull();
    expect(documentPath(repo, "//server/share/a.pdf", home)).toBeNull();
    expect(documentPath(repo, String.raw`\\server\share\a.pdf`, home)).toBeNull();
    expect(documentPath(repo, "a\0.pdf", home)).toBeNull();
    expect(documentPath(repo, "", home)).toBeNull();
  });
});

describe("hasPdfHeader", () => {
  it("finds %PDF- at the start or a little after it", () => {
    expect(hasPdfHeader(PDF)).toBe(true);
    expect(hasPdfHeader(new Uint8Array([0x0a, 0x0a, ...PDF]))).toBe(true);
    expect(hasPdfHeader(new TextEncoder().encode("root:x:0:0:root"))).toBe(false);
    expect(hasPdfHeader(new Uint8Array())).toBe(false);
  });
});

describe("readDocument", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-documents-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("only returns a sandbox URL for an HTML file and checks symlink targets", async () => {
    const file = join(dir, "review.html");
    await writeFile(file, "<p>hello</p>");
    expect(await htmlDocument(file)).toEqual({ name: "review.html", path: file, src: expect.stringMatching(/^klein-viz:\/\/document\//) });
    await writeFile(join(dir, "other.txt"), "text");
    await symlink(join(dir, "other.txt"), join(dir, "other.html"));
    await expect(htmlDocument(join(dir, "other.html"))).rejects.toThrow("HTML file");
    await writeFile(join(dir, "empty.htm"), "");
    await expect(htmlDocument(join(dir, "empty.htm"))).rejects.toThrow("empty");
  });

  it("reads a PDF with its name and absolute path", async () => {
    await writeFile(join(dir, "w3.pdf"), PDF);
    const file = await readDocument(join(dir, "w3.pdf"));
    expect(file.name).toBe("w3.pdf");
    expect(file.path).toBe(join(dir, "w3.pdf"));
    expect([...file.bytes]).toEqual([...PDF]);
  });

  it("refuses a file that only has a PDF's name", async () => {
    await writeFile(join(dir, "fake.pdf"), "not a pdf at all");
    await expect(readDocument(join(dir, "fake.pdf"))).rejects.toThrow("isn't a PDF");
  });

  it("says when the file is gone, empty or a folder", async () => {
    await expect(readDocument(join(dir, "gone.pdf"))).rejects.toThrow("isn't there any more");
    await writeFile(join(dir, "empty.pdf"), "");
    await expect(readDocument(join(dir, "empty.pdf"))).rejects.toThrow("is empty");
    await mkdir(join(dir, "folder.pdf"));
    await expect(readDocument(join(dir, "folder.pdf"))).rejects.toThrow("isn't a file");
  });

  it("follows a link only to a real PDF", async () => {
    await writeFile(join(dir, "secret.txt"), "password");
    await symlink(join(dir, "secret.txt"), join(dir, "link.pdf"));
    await expect(readDocument(join(dir, "link.pdf"))).rejects.toThrow("isn't a PDF");
  });
});

describe("findDocuments", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "klein-finddocs-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("lists PDFs and HTML files, shallowest first", async () => {
    await mkdir(join(dir, "lectures"));
    await writeFile(join(dir, "lectures", "w10.pdf"), PDF);
    await writeFile(join(dir, "lectures", "w2.pdf"), PDF);
    await writeFile(join(dir, "Syllabus.PDF"), PDF);
    await writeFile(join(dir, "notes.md"), "#");
    await writeFile(join(dir, "report.HTML"), "<p>Report</p>");
    expect(await findDocuments(dir)).toEqual(["report.HTML", "Syllabus.PDF", "lectures/w2.pdf", "lectures/w10.pdf"]);
  });
});

describe("document links", () => {
  it("keeps a PDF's page through linkTarget, and only a PDF's", () => {
    expect(linkTarget("slides.pdf#page=14")).toBe("slides.pdf#page=14");
    expect(linkTarget("file:///uni/a%20b.pdf#page=3")).toBe("/uni/a b.pdf#page=3");
    expect(linkTarget("notes.md#page=3")).toBe("notes.md");
    expect(linkTarget("src/a.ts#L3")).toBe("src/a.ts:3");
  });

  it("reads the page from #page=N or :N", () => {
    expect(documentLink("slides.pdf#page=14")).toEqual({ path: "slides.pdf", page: 14 });
    expect(documentLink("/uni/Slides.PDF:7")).toEqual({ path: "/uni/Slides.PDF", page: 7 });
    expect(documentLink("slides.pdf")).toEqual({ path: "slides.pdf" });
    expect(documentLink("slides.pdf#page=0")).toEqual({ path: "slides.pdf" });
    expect(documentLink("src/a.ts:3")).toBeNull();
  });

  it("drops the page for Copy path and Show in folder", () => {
    expect(withoutPage("slides.pdf#page=14")).toBe("slides.pdf");
    expect(withoutPage("src/a.ts:3")).toBe("src/a.ts:3");
  });

  it("finds @mentions of PDFs in a sent prompt", () => {
    const text = 'Explain @lectures/w3.pdf and @"Week 4 notes.pdf", not @src/a.ts or me@x.pdf';
    const found = pdfMentions(text);
    expect(found.map((mention) => mention.path)).toEqual(["lectures/w3.pdf", "Week 4 notes.pdf"]);
    expect(found.map((mention) => text.slice(mention.start, mention.end))).toEqual([
      "@lectures/w3.pdf",
      '@"Week 4 notes.pdf"',
    ]);
  });
});

describe("repairText", () => {
  it("mends Latin-1 umlauts read as Mac Roman", () => {
    expect(repairText("W‰hrend des Semesters")).toBe("Während des Semesters");
    expect(repairText("Einf¸hrung und ‹berblick")).toBe("Einführung und Überblick");
    expect(repairText("grˆssere Gr¸nde, Strasse")).toBe("grössere Gründe, Strasse");
  });

  it("leaves text that only has the characters in their own right", () => {
    expect(repairText("Zinsen in ‰ (Promille)")).toBe("Zinsen in ‰ (Promille)");
    expect(repairText("plain ASCII")).toBe("plain ASCII");
  });

  it("keeps every character's place", () => {
    const text = "f¸r ‹bung";
    expect(repairText(text)).toHaveLength(text.length);
  });
});

describe("findMatches", () => {
  const pages = [
    { items: ["Gradient", " descent", " is"], eol: [false, false, true] },
    undefined,
    { items: ["The gradient", "descent step"], eol: [true, false] },
  ];

  it("finds hits across items and line breaks, ignoring case and spacing", () => {
    const hits = findMatches(pages, "gradient  descent");
    expect(hits.map((hit) => hit.page)).toEqual([1, 3]);
    expect(hits[0]).toEqual({ page: 1, start: { item: 0, offset: 0 }, end: { item: 1, offset: 8 } });
    expect(hits[1]).toEqual({ page: 3, start: { item: 0, offset: 4 }, end: { item: 1, offset: 7 } });
  });

  it("finds nothing for an empty query", () => {
    expect(findMatches(pages, "  ")).toEqual([]);
  });
});

describe("asking about a passage or region", () => {
  it("names files inside the chat's folder by their relative path", () => {
    expect(documentLabel("/repo/lectures/w3.pdf", "/repo")).toBe("lectures/w3.pdf");
    expect(documentLabel("/uni/w3.pdf", "/repo")).toBe("/uni/w3.pdf");
    expect(documentLabel("/repository/w3.pdf", "/repo")).toBe("/repository/w3.pdf");
  });

  it("quotes the passage with its source under it", () => {
    expect(passageQuote("  Gradient de­scent  \n\n\n\nsteps \n", "w3.pdf", 14)).toBe(
      "Gradient descent\n\nsteps\n— w3.pdf, page 14",
    );
    expect(regionQuote("w3.pdf", 2)).toContain("w3.pdf, page 2");
  });

  it("names a region's image after the file and page", () => {
    expect(regionFileName("Week 3: Slides.pdf", 14)).toBe("Week-3-Slides-p14.png");
    expect(regionFileName(".pdf", 1)).toBe("document-p1.png");
  });

  it("keeps a dragged box on the page whichever way it was drawn", () => {
    expect(regionBetween({ x: 0.8, y: 0.5 }, { x: 0.2, y: 1.4 })).toEqual({ x: 0.2, y: 0.5, width: 0.6000000000000001, height: 0.5 });
  });
});

describe("PDF paths in inline code", () => {
  it("opens like a link, page and all", () => {
    const html = markdownBlocks("See `lectures/w3.pdf#page=14` and `~/uni/Notes.PDF`.", false).join("");
    expect(html).toContain('data-file="lectures/w3.pdf#page=14"');
    expect(html).toContain('<code>lectures/w3.pdf#page=14</code>');
    expect(html).toContain('data-file="~/uni/Notes.PDF"');
  });

  it("leaves other code alone, and commands that only mention a PDF", () => {
    const html = markdownBlocks("Run `pdftotext a.pdf -` or `src/a.ts`.", false).join("");
    expect(html).not.toContain("data-file");
    expect(html).toContain("<code>pdftotext a.pdf -</code>");
  });

  it("doesn't nest a link inside a link", () => {
    const html = markdownBlocks("[the slides `w3.pdf`](w3.pdf#page=2)", false).join("");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('data-file="w3.pdf#page=2"');
  });
});

describe("agents learn about page links", () => {
  it("is part of the instructions Klein's chats carry", () => {
    expect(VIZ_INSTRUCTIONS).toContain(PDF_PAGE_LINK_INSTRUCTIONS);
    expect(PDF_PAGE_LINK_INSTRUCTIONS).toContain("#page=N");
  });
});

describe("the Document tab's width", () => {
  it("starts at half the window, never under the usual panel", () => {
    expect(documentPanelDefault(1920)).toBe(960);
    expect(documentPanelDefault(800)).toBe(460);
  });

  it("is laid out within the chat's minimum", () => {
    const { panel } = paneLayout({ windowWidth: 1200, sidebarWidth: undefined, sidePanelWidth: documentPanelDefault(1200), sidebarShown: true, panelOpen: true });
    expect(panel.width).toBe(1200 - 248 - 420);
  });
});

describe("the document each chat had open", () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
  }

  it("remembers and forgets per chat", () => {
    const storage = memoryStorage();
    setChatDocument("chat-1", "/uni/w3.pdf", storage, 1);
    setChatDocument("chat-2", "/uni/w4.pdf", storage, 2);
    expect(chatDocument("chat-1", storage)).toBe("/uni/w3.pdf");
    setChatDocument("chat-1", null, storage);
    expect(chatDocument("chat-1", storage)).toBeUndefined();
    expect(chatDocument("chat-2", storage)).toBe("/uni/w4.pdf");
  });
});

describe("page memory and zoom", () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
  }

  it("remembers the page and zoom per file", () => {
    const storage = memoryStorage();
    rememberPlace("/uni/w3.pdf", { page: 14, zoom: 1.5 }, storage, 1);
    expect(recallPlace("/uni/w3.pdf", storage)).toEqual({ page: 14, zoom: 1.5, at: 1 });
    expect(recallPlace("/uni/other.pdf", storage)).toBeUndefined();
  });

  it("forgets the oldest files past its limit", () => {
    const storage = memoryStorage();
    for (let index = 0; index < 205; index += 1) rememberPlace(`/f${index}.pdf`, { page: 1, zoom: "fit" }, storage, index);
    expect(recallPlace("/f0.pdf", storage)).toBeUndefined();
    expect(recallPlace("/f204.pdf", storage)?.page).toBe(1);
  });

  it("survives a damaged entry", () => {
    const storage = memoryStorage();
    storage.setItem("klein.documents", "{not json");
    expect(recallPlace("/a.pdf", storage)).toBeUndefined();
    storage.setItem("klein.documents", JSON.stringify({ "/a.pdf": { page: 3, zoom: 99, at: 1 } }));
    expect(recallPlace("/a.pdf", storage)).toEqual({ page: 3, zoom: "fit", at: 1 });
  });

  it("steps zoom through the usual levels", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(0.37, 1)).toBe(0.5);
    expect(stepZoom(5, 1)).toBe(5);
    expect(stepZoom(0.25, -1)).toBe(0.25);
  });
});
