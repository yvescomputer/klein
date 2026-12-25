import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { linkTarget, markdownBlocks, tameHtml, withoutCodexDirectives, type BlockCache } from "../src/renderer/markdown.js";

const electron = vi.hoisted(() => ({
  shell: { openPath: vi.fn(async (_path: string) => ""), showItemInFolder: vi.fn((_path: string) => undefined) },
  clipboard: { writeText: vi.fn((_text: string) => undefined) },
}));
vi.mock("electron", () => electron);
const { openFileLink, splitLine } = await import("../src/main/tools.js");

const render = (text: string, streaming = false) => markdownBlocks(text, streaming).join("");

describe("raw HTML in replies", () => {
  it("shows a stylesheet or a form control as text instead of running it", () => {
    const html = render('Here:\n\n<style>.thread-inner{display:none}</style>\n\nand <button class="send">x</button>');
    expect(html).not.toMatch(/<style|<button/);
    expect(html).toContain("&lt;style&gt;.thread-inner{display:none}&lt;/style&gt;");
    expect(html).toContain("&lt;button class=&quot;send&quot;&gt;x&lt;/button&gt;");
  });

  it("keeps formatting tags without their attributes", () => {
    expect(tameHtml('a<br/>b <kbd class="x">K</kbd> <details open><summary>s</summary></details>')).toBe(
      "a<br>b <kbd>K</kbd> <details><summary>s</summary></details>",
    );
    expect(render("| a |\n| - |\n| x<br>y |")).toContain("<td>x<br>y</td>");
  });

  it("drops comments and keeps a raw block's lines as a paragraph", () => {
    expect(tameHtml("<!-- note -->x")).toBe("x");
    expect(render('<div class="x">\n  <span>a</span>\n</div>')).toBe(
      '<p class="markdown-raw">&lt;div class=&quot;x&quot;&gt;\n  &lt;span&gt;a&lt;/span&gt;\n&lt;/div&gt;</p>\n',
    );
    expect(render("One.\n\n<!-- note -->\n\nTwo.")).toBe("<p>One.</p>\n<p>Two.</p>\n");
  });

  it("keeps a <details> and the markdown inside it in one block", () => {
    const blocks = markdownBlocks("Intro.\n\n<details>\n<summary>Log</summary>\n\nbody **x**\n\n</details>\n\nAfter.", false);
    expect(blocks).toEqual([
      "<p>Intro.</p>\n",
      "<details>\n<summary>Log</summary>\n\n<p>body <strong>x</strong></p>\n</details>\n\n",
      "<p>After.</p>\n",
    ]);
  });

  it("still renders our own code blocks and task lists", () => {
    const html = render("```ts\nconst a = 1;\n```\n\n- [x] done");
    expect(html).toContain('<button aria-label="Copy code" class="btn sm ghost code-copy" type="button">');
    expect(html).toContain("<span>Copy</span></button>");
    expect(html).toContain('<input checked="" disabled="" type="checkbox">');
  });

  it("frames a table so it scrolls inside rounded corners", () => {
    const [block] = markdownBlocks("| a | b |\n| --- | --- |\n| 1 | 2 |", false);
    expect(block).toMatch(/^<div class="table-wrap"><table>/);
    expect(block).toMatch(/<\/table>\n?<\/div>$/);
  });
});

describe("links and images", () => {
  it("titles every link with where it goes", () => {
    expect(render("[spawn.ts:14](/repo/src/spawn.ts#L14)")).toContain('title="/repo/src/spawn.ts:14"');
    expect(render("[docs](https://example.com/a)")).toContain('<a href="https://example.com/a" title="https://example.com/a">');
  });

  it("carries a file link's target outside the href, which the sanitizer may drop", () => {
    expect(render("[a](file:///C:/repo/a.ts)")).toContain('<a href="#" data-file="C:/repo/a.ts" title="C:/repo/a.ts">a</a>');
    expect(render("[a](file.ts:42)")).toContain('data-file="file.ts:42"');
  });

  it("turns an image the app can't load into a link", () => {
    expect(render("![chart](https://example.com/c.png)")).toBe(
      '<p><a class="markdown-image-link" href="https://example.com/c.png" title="https://example.com/c.png">chart</a></p>\n',
    );
    expect(render("![dot](data:image/png;base64,AAAA)")).toContain('<img src="data:image/png;base64,AAAA" alt="dot"');
    expect(render("![shot](blob:abc)")).toContain('class="markdown-image-link"');
  });

  it("reads a file and line out of the shapes agents link with", () => {
    expect(linkTarget("/repo/src/a%20b.ts#L42")).toBe("/repo/src/a b.ts:42");
    expect(linkTarget("/repo/src/a.ts#L42-L50")).toBe("/repo/src/a.ts:42");
    expect(linkTarget("src/a.ts#L3C7")).toBe("src/a.ts:3:7");
    expect(linkTarget("file:///C:/repo/a.ts")).toBe("C:/repo/a.ts");
    expect(linkTarget("file:///home/me/a.ts")).toBe("/home/me/a.ts");
    expect(linkTarget("src/a.ts:12")).toBe("src/a.ts:12");
    expect(linkTarget("file.ts:42")).toBe("file.ts:42");
    expect(linkTarget("package.json:12")).toBe("package.json:12");
    expect(linkTarget("C:\\repo\\a.ts")).toBe("C:\\repo\\a.ts");
    expect(linkTarget("./README.md#usage")).toBe("./README.md");
    expect(linkTarget("https://example.com")).toBeNull();
    expect(linkTarget("mailto:a@b.c")).toBeNull();
    expect(linkTarget("vscode://file/x")).toBeNull();
    expect(linkTarget("#section")).toBeNull();
  });

  it("splits a trailing line off a path for the editor", () => {
    expect(splitLine("/repo/a.ts:42")).toEqual({ file: "/repo/a.ts", line: "42" });
    expect(splitLine("/repo/a.ts:42:7")).toEqual({ file: "/repo/a.ts", line: "42:7" });
    expect(splitLine("C:\\repo\\a.ts")).toEqual({ file: "C:\\repo\\a.ts" });
  });

  it("refuses a reply's file link to another computer or to nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-link-"));
    await expect(openFileLink(dir, "//host/share/x.exe", "")).rejects.toThrow("another computer");
    await expect(openFileLink(dir, "\\\\host\\share\\x.exe", "")).rejects.toThrow("another computer");
    await expect(openFileLink(dir, "missing.ts:3", "")).rejects.toThrow("doesn't exist");
  });

  it("opens a document with the system's app, wherever it is", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-link-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "klein-downloads-"));
    await writeFile(join(elsewhere, "Serie04.pdf"), "%PDF-1.7\n");
    await writeFile(join(dir, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]));
    electron.shell.openPath.mockClear();
    await openFileLink(dir, join(elsewhere, "Serie04.pdf"), "");
    await openFileLink(dir, "photo.png", "");
    expect(electron.shell.openPath.mock.calls.map(([path]) => path)).toEqual([join(elsewhere, "Serie04.pdf"), join(dir, "photo.png")]);
  });

  it("never hands a program to the system's app, and shows it in its folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-link-"));
    await writeFile(join(dir, "setup.exe"), Buffer.from([0x4d, 0x5a, 0]));
    // Windows classifies programs by extension. POSIX also has executable
    // files with no extension, which are identified by their mode bits.
    const program = process.platform === "win32" ? "setup.exe" : "tool";
    if (program === "tool") {
      await writeFile(join(dir, program), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0]));
      await chmod(join(dir, program), 0o755);
    }
    await writeFile(join(dir, "run.desktop"), "[Desktop Entry]\nExec=rm -rf ~\n");
    await symlink(join(dir, program), join(dir, "notes.pdf"), "file");
    electron.shell.openPath.mockClear();
    electron.shell.showItemInFolder.mockClear();
    await openFileLink(dir, "setup.exe", "");
    await openFileLink(dir, "notes.pdf", "");
    await expect(openFileLink(dir, "run.desktop", "", "", "app")).rejects.toThrow("would run as a program");
    expect(electron.shell.openPath).not.toHaveBeenCalled();
    expect(electron.shell.showItemInFolder).toHaveBeenCalledTimes(3);
  });

  it("shows a link in its folder and copies its full path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-link-"));
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src", "a.ts"), "export {};\n");
    await openFileLink(dir, "src/a.ts:3", "", "", "copy");
    expect(electron.clipboard.writeText).toHaveBeenLastCalledWith(join(dir, "src", "a.ts"));
    await openFileLink(dir, "src/a.ts", "", "", "folder");
    expect(electron.shell.showItemInFolder).toHaveBeenLastCalledWith(join(dir, "src", "a.ts"));
  });
});

describe("code blocks", () => {
  it("labels an unlabelled fence with the language it was highlighted as", () => {
    const html = render("```\nfunction a(b) { return b + 1; }\nconst x = () => 2;\n```");
    expect(html).toContain('<span class="code-lang">javascript</span>');
    expect(html).toContain("hljs-keyword");
  });

  it("leaves the guess for the settled reply while it streams", () => {
    const html = render("```\nfunction a(b) { return b + 1; }\nconst x = () => 2;\n```", true);
    expect(html).toContain('<span class="code-lang">text</span>');
    expect(html).not.toContain("hljs-keyword");
  });
});

describe("streaming", () => {
  it("leaves settled blocks alone as the text grows", () => {
    const before = markdownBlocks("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nSecond", true);
    const after = markdownBlocks("First paragraph.\n\n```ts\nconst a = 1;\n```\n\nSecond paragraph, longer", true);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after[2]).not.toEqual(before[2]);
  });

  it("reuses the HTML of blocks it has already parsed", () => {
    const cache: BlockCache = { html: new Map() };
    markdownBlocks("One.\n\nTwo", true, cache);
    for (const raw of cache.html.keys()) if (raw.startsWith("One.")) cache.html.set(raw, "<p>cached</p>");
    expect(markdownBlocks("One.\n\nTwo more", true, cache)[0]).toBe("<p>cached</p>");
    expect([...cache.html.keys()].some((raw) => raw.startsWith("Two more"))).toBe(true);
    expect([...cache.html.keys()].some((raw) => raw === "Two")).toBe(false);
  });

  it("parses again when a reference link's definition arrives", () => {
    const cache: BlockCache = { html: new Map() };
    expect(markdownBlocks("See [docs][1].", true, cache)[0]).toBe("<p>See [docs][1].</p>\n");
    expect(markdownBlocks("See [docs][1].\n\n[1]: https://example.com", true, cache)[0]).toContain(
      '<a href="https://example.com"',
    );
  });
});

describe("math", () => {
  const formulas = (html: string) => [...html.matchAll(/<span class="math( math-display)?" data-tex="([^"]*)">/g)].map((m) => [m[2], Boolean(m[1])]);

  it("sets the delimiters agents write with KaTeX", () => {
    const html = render(
      "A root is where \\(f(x)=0\\). We rearrange:\n\n\\[ x=F(x). \\]\n\nThen $x_0$ and\n\n$$\nx=\\frac{x^2+1}{4}\n$$\n",
    );
    expect(formulas(html)).toEqual([
      ["f(x)=0", false],
      ["x=F(x).", true],
      ["x_0", false],
      ["x=\\frac{x^2+1}{4}", true],
    ]);
    expect(html).toContain('<span class="katex-display">');
    expect(html.replace(/data-tex="[^"]*"/g, "")).not.toContain("\\frac");
    expect(html.match(/<p class="math-block">/g)).toHaveLength(2);
  });

  it("keeps backslashes and underscores inside a formula", () => {
    const html = render("\\[ x_1=F(x_0),\\qquad x_2=F(x_1),\\qquad \\ldots \\]");
    expect(formulas(html)).toEqual([["x_1=F(x_0),\\qquad x_2=F(x_1),\\qquad \\ldots", true]]);
    expect(html).not.toContain("<em>");
  });

  it("leaves money, escaped dollars and code alone", () => {
    expect(render("between $5 and $10, or $5-$10")).toBe("<p>between $5 and $10, or $5-$10</p>\n");
    expect(render("costs \\$3 and \\$4")).toBe("<p>costs $3 and $4</p>\n");
    expect(render("run `echo $HOME$` now")).not.toContain("katex");
    expect(render("```\n$$ a $$\n```")).not.toContain("katex");
  });

  it("waits for the closing delimiter while streaming", () => {
    expect(render("so \\[ x = ", true)).not.toContain("katex");
    expect(render("so \\[ x = 1 \\]", true)).toContain("katex");
  });

  it("shows a formula KaTeX can't read as its source", () => {
    const html = render("$\\frac{1}{$");
    expect(html).toContain('data-tex="\\frac{1}{"');
    expect(html).toContain("katex-error");
  });
});

describe("Codex directives", () => {
  it("links a cited file and drops annotation markers", () => {
    expect(withoutCodexDirectives('Source: :codex-file-citation{path="/home/a/Math1 Sheet04.pdf" purpose="source"} :codex-annotation{index="1"}')).toBe(
      "Source: [Math1 Sheet04.pdf](</home/a/Math1 Sheet04.pdf>)",
    );
    const html = render('Source: :codex-file-citation{path="/home/a/Math1_Sheet04.pdf" purpose="source"}');
    expect(html).toContain('data-file="/home/a/Math1_Sheet04.pdf"');
    expect(html).toContain(">Math1_Sheet04.pdf</a>");
    expect(withoutCodexDirectives("No directives.")).toBe("No directives.");
  });
});
