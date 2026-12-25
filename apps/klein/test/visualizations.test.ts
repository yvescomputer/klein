import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient, bridgeSocketName } from "@klein-kit/computer";
import type { ToolResult } from "@klein-kit/computer";
import {
  codexViz,
  fromBase64Url,
  htmlDocumentUrl,
  isVizTool,
  shownViz,
  VIZ_MAX_BYTES,
  vizCodexUrl,
  vizSnapshotUrl,
} from "../src/shared/visualizations.js";
import { markdownBlocks } from "../src/renderer/markdown.js";
import { turnVisualizations } from "../src/renderer/visualizations.js";
import type { TimelineRow } from "../src/renderer/workgroups.js";
import { vizDocument, VIZ_FRAME_CSP } from "../src/main/viz-frame.js";

vi.mock("electron", () => ({ protocol: {} }));
const { resolveVizUrl, setVizState, VizHost, vizState } = await import("../src/main/visualizations.js");

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const text = (result: ToolResult) => result.content.map((part) => ("text" in part ? part.text : "")).join("");
const idOf = (result: ToolResult) => /klein-visualization: (\S+)/.exec(text(result))?.[1];

describe("show_visualization", () => {
  it("keeps a copy of the fragment and answers with its id", async () => {
    const root = await tempDir("klein-viz-");
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const result = await host.call("chat-1", "show_visualization", { title: "Rainfall", html: '<div id="r">rain</div>' });
    expect(result.isError).toBeUndefined();
    const id = idOf(result)!;
    expect(text(result)).toContain("Shown to the user under your reply: “Rainfall”.");
    expect(await readFile(join(root, `${id}.html`), "utf8")).toBe('<div id="r">rain</div>');
    expect(JSON.parse(await readFile(join(root, `${id}.json`), "utf8"))).toMatchObject({ id, chatId: "chat-1", title: "Rainfall", wide: false });
  });

  it("copies an agent's file, so later edits to it don't change what was shown", async () => {
    const root = await tempDir("klein-viz-");
    const work = await tempDir("klein-viz-work-");
    const file = join(work, "plot.html");
    await writeFile(file, "<svg></svg>");
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const id = idOf(await host.call("chat-1", "show_visualization", { title: "Plot", path: file, wide: true }))!;
    await writeFile(file, "<p>changed</p>");
    expect(await readFile(join(root, `${id}.html`), "utf8")).toBe("<svg></svg>");
    expect(JSON.parse(await readFile(join(root, `${id}.json`), "utf8"))).toMatchObject({ wide: true, source: file });
  });

  it("says what is wrong with a call it can't show", async () => {
    const root = await tempDir("klein-viz-");
    const work = await tempDir("klein-viz-work-");
    await writeFile(join(work, "notes.md"), "# hi");
    await writeFile(join(work, "big.html"), "x".repeat(VIZ_MAX_BYTES + 1));
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const error = async (args: Record<string, unknown>) => {
      const result = await host.call("chat-1", "show_visualization", { title: "T", ...args });
      expect(result.isError).toBe(true);
      return text(result);
    };
    expect(await error({})).toContain("either html or path");
    expect(await error({ html: "<p></p>", path: "/a.html" })).toContain("either html or path");
    expect(await error({ path: "plot.html" })).toContain("absolute");
    expect(await error({ path: join(work, "notes.md") })).toContain(".html file");
    expect(await error({ path: join(work, "missing.html") })).toContain("doesn't exist");
    expect(await error({ path: join(work, "big.html") })).toContain("under 2 MB");
    expect(await error({ html: "   " })).toContain("empty");
    expect(await error({ html: "<p></p>", wide: "yes" })).toContain("wide");
    expect(text(await host.call("chat-1", "show_visualization", { html: "<p></p>" }))).toContain("title is required");
  });

  it.skipIf(process.platform !== "linux")("defaults to in-process HTTP on Linux without spawning an Electron stdio bridge", async () => {
    const root = await tempDir("klein-viz-");
    const host = new VizHost({ root, mcpScript: join(root, "visualize-mcp.mjs"), runtimeDir: root, platform: "linux" });
    cleanups.push(() => host.close());
    const server = await host.attach("chat-1");
    expect(server.config.name).toBe("klein-visualize");
    expect(server.config.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\//);
    expect(server.config.command).toBeUndefined();
    const callViz = () =>
      fetch(server.config.url!, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "show_visualization", arguments: { title: "T", html: "<p>x</p>" } },
        }),
      });
    // Linux loopback peer check fails closed before agentStarted(token, pid).
    expect((await callViz()).status).toBe(403);
    host.agentStarted(server.token, process.pid);
    const res = await callViz();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { content: Array<{ type: "text"; text: string }> } };
    expect(idOf(body.result)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.skipIf(process.platform !== "linux")("serves the shipped server over the chat's bridge", async () => {
    const root = await tempDir("klein-viz-");
    const host = new VizHost({
      root,
      mcpScript: join(root, "visualize-mcp.mjs"),
      runtimeDir: root,
      platform: "linux",
      transport: "bridge",
    });
    cleanups.push(() => host.close());
    const server = await host.attach("chat-1");
    expect(server.config).toMatchObject({
      name: "klein-visualize",
      args: [join(root, "visualize-mcp.mjs")],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        KLEIN_VIZ_SOCKET: join(root, "klein", await bridgeSocketName(process.pid, "/proc", "visualize")),
        KLEIN_VIZ_TOKEN: server.token,
      },
      autoApprove: true,
    });
    const client = new BridgeClient({ socketPath: server.config.env!.KLEIN_VIZ_SOCKET!, token: server.token });
    cleanups.push(async () => client.close());
    expect(idOf(await client.call("show_visualization", { title: "T", html: "<p>x</p>" }))).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("an agent that doesn't pass results on (Antigravity)", () => {
  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64")}`;

  it("gets each call's result back from what Klein answered, once", async () => {
    const root = await tempDir("klein-viz-");
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const first = idOf(await host.call("chat-1", "show_visualization", { title: "Rain", html: "<p>1</p>" }));
    const second = idOf(await host.call("chat-1", "show_visualization", { title: "Rain", html: "<p>2</p>" }));
    await host.call("chat-1", "show_visualization", { title: "Broken" });
    // agy adds its own toolSummary to the input.
    const input = (html: string) => ({ title: "Rain", html, toolSummary: "Show rain" });
    expect(host.takeShown("chat-2", "show_visualization", input("<p>2</p>"))).toBeUndefined();
    expect(host.takeShown("chat-1", "show_media", input("<p>2</p>"))).toBeUndefined();
    expect(host.takeShown("chat-1", "show_visualization", input("<p>2</p>"))).toContain(`klein-visualization: ${second}`);
    expect(host.takeShown("chat-1", "show_visualization", input("<p>2</p>"))).toBeUndefined();
    expect(host.takeShown("chat-1", "show_visualization", input("<p>1</p>"))).toContain(`klein-visualization: ${first}`);
    expect(host.takeShown("chat-1", "show_visualization", { title: "Broken" })).toBeUndefined();
  });

  it("mends a saved timeline whose calls never got their results", async () => {
    const root = await tempDir("klein-viz-");
    const before = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const rain = idOf(await before.call("chat-1", "show_visualization", { title: "Rain", html: "<p>rain</p>", wide: true }))!;
    const again = idOf(await before.call("chat-1", "show_visualization", { title: "Rain", html: "<p>rain</p>" }))!;
    const shot = text(await before.call("chat-1", "show_media", { source: png, title: "Shot" }));
    await before.call("chat-2", "show_visualization", { title: "Other", html: "<p>other</p>" });
    const call = (name: string, input: Record<string, unknown>, status = "success") =>
      ({ kind: "tool", id: name, toolId: name, name, input: { ...input, toolSummary: "x" }, output: "", status });
    const items: Record<string, unknown>[] = [
      call("mcp_klein-visualize_show_visualization", { title: "Rain", html: "<p>rain</p>", wide: true }),
      { kind: "subagent", items: [call("mcp_klein-visualize_show_visualization", { title: "Rain", html: "<p>rain</p>" })] },
      call("mcp_klein-visualize_show_media", { source: png, title: "Shot" }),
      call("mcp_klein-visualize_show_visualization", { title: "Other", html: "<p>other</p>" }),
      call("mcp_klein-visualize_show_visualization", { title: "Rain", html: "<p>rain</p>" }, "error"),
    ];
    // A later Klein, with nothing in memory.
    const after = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    expect(await after.recover("chat-1", items)).toBe(true);
    const output = (item: unknown) => (item as { output: string }).output;
    expect(shownViz(items[0]!["input"], output(items[0]))).toEqual({ id: rain, title: "Rain", wide: true });
    expect(shownViz(null, output((items[1]!["items"] as unknown[])[0]))?.id).toBe(again);
    expect(output(items[2])).toBe(shot);
    expect(output(items[3])).toBe("");
    expect(output(items[4])).toBe("");
    expect(await after.recover("chat-1", items)).toBe(false);
  });
});

describe("the klein-viz: scheme", () => {
  it("serves snapshots, the HTML files Codex referred to and Klein's fonts, and nothing else", async () => {
    const root = await tempDir("klein-viz-");
    const work = await tempDir("klein-codex-work-");
    const chart = join(work, "chart.html");
    await writeFile(chart, "<div></div>");
    await writeFile(join(work, "notes.txt"), "secret");
    await symlink(join(work, "notes.txt"), join(work, "notes.html"));
    const options = { root, fonts: join(root, "fonts") };
    const id = "0b9a6f7e-3c55-4d1a-9b7e-2f4c1d2e3a4b";

    expect(await resolveVizUrl(options, vizSnapshotUrl(id))).toEqual({ kind: "page", path: join(root, `${id}.html`) });
    expect(await resolveVizUrl(options, htmlDocumentUrl(chart))).toMatchObject({ kind: "document" });
    expect(await resolveVizUrl(options, htmlDocumentUrl(join(work, "notes.html")))).toBeNull();
    expect(await resolveVizUrl(options, htmlDocumentUrl(join(work, "notes.txt")))).toBeNull();
    expect(await resolveVizUrl(options, htmlDocumentUrl("chart.html"))).toBeNull();
    expect(await resolveVizUrl(options, vizCodexUrl(chart))).toMatchObject({ kind: "page" });
    expect(await resolveVizUrl(options, "klein-viz://assets/fonts/geist-latin.woff2")).toEqual({ kind: "font", path: join(options.fonts, "geist-latin.woff2") });

    expect(await resolveVizUrl(options, "klein-viz://v/../../etc/passwd")).toBeNull();
    expect(await resolveVizUrl(options, vizCodexUrl(join(work, "notes.txt")))).toBeNull();
    // Named like a page, but not one.
    expect(await resolveVizUrl(options, vizCodexUrl(join(work, "notes.html")))).toBeNull();
    expect(await resolveVizUrl(options, vizCodexUrl(join(work, "gone.html")))).toBeNull();
    expect(await resolveVizUrl(options, vizCodexUrl("chart.html"))).toBeNull();
    expect(await resolveVizUrl(options, "klein-viz://assets/fonts/..%2F..%2Fmain.js")).toBeNull();
    expect(await resolveVizUrl(options, `${vizSnapshotUrl(id)}?x=1`)).toBeNull();
  });

  it("wraps a fragment to run once the chat has answered, and keeps a whole page's own", () => {
    const fragment = vizDocument('<div id="a"></div><script>draw()</script>');
    expect(fragment).toMatch(/^<!doctype html><html><head><meta charset="utf-8">/);
    expect(fragment).toContain('<template id="klein-viz-fragment"><div id="a"></div><script>draw()</script></template>');
    expect(fragment).toContain("window.openai");

    expect(vizDocument("<!doctype html><title>Report</title>")).toContain("<!doctype html><head><meta");
    const page = vizDocument('<!doctype html><html lang="en"><head><title>x</title></head><body>hi</body></html>');
    expect(page).toMatch(/^<!doctype html><html lang="en"><head><meta charset="utf-8">/);
    expect(page).toContain("<title>x</title></head><body>hi</body>");
    expect(page).not.toContain("klein-viz-fragment\"><");
  });

  it("lets a frame load from the CDNs only, and never reach anywhere else", () => {
    expect(VIZ_FRAME_CSP).toContain("default-src 'none'");
    expect(VIZ_FRAME_CSP).toContain("connect-src https://cdn.jsdelivr.net");
    expect(VIZ_FRAME_CSP).not.toMatch(/\*|https:(?!\/\/)/);
  });

  it("keeps a visualization's state, but not a huge one", async () => {
    const root = await tempDir("klein-viz-");
    expect(await vizState(root, "klein-viz://v/x")).toBeNull();
    await setVizState(root, "klein-viz://v/x", { tab: "rain" });
    expect(await vizState(root, "klein-viz://v/x")).toEqual({ tab: "rain" });
    await setVizState(root, "klein-viz://v/x", { blob: "x".repeat(20_000) });
    expect(await vizState(root, "klein-viz://v/x")).toEqual({ tab: "rain" });
  });
});

describe("a chat's visualizations", () => {
  const id = "0b9a6f7e-3c55-4d1a-9b7e-2f4c1d2e3a4b";

  it("knows the tool by either agent's name for it, and reads what it showed", () => {
    expect(isVizTool("mcp__klein-visualize__show_visualization")).toBe(true);
    expect(isVizTool("klein-visualize/show_visualization")).toBe(true);
    expect(isVizTool("mcp_klein-visualize_show_visualization")).toBe(true);
    expect(isVizTool("mcp_klein_visualize_show_media")).toBe(true);
    expect(isVizTool("mcp_klein-visualize_show_everything")).toBe(false);
    expect(isVizTool("show_visualization")).toBe(false);
    const output = `Shown to the user under your reply: “Rain”.\nklein-visualization: ${id}\n`;
    expect(shownViz({ title: "Rain", html: "<p></p>" }, output)).toEqual({ id, title: "Rain", wide: false });
    // Codex: the call, with its arguments inside; its progress may come first.
    expect(shownViz({ server: "klein-visualize", arguments: { title: "Rain", wide: true } }, `Drawing\n${output}`)).toEqual({ id, title: "Rain", wide: true });
    expect(shownViz({ title: "Rain" }, "INVALID_ARGUMENT: title is required.")).toBeUndefined();
  });

  it("gathers a turn's visualizations, subagents' included, once each", () => {
    const tool = (toolId: string, output: string, status: "success" | "error" = "success") => ({
      kind: "tool" as const,
      id: toolId,
      toolId,
      name: "mcp__klein-visualize__show_visualization",
      toolKind: "mcp" as const,
      input: { title: `T ${toolId}` },
      output,
      status,
    });
    const other = "1b9a6f7e-3c55-4d1a-9b7e-2f4c1d2e3a4b";
    const rows: TimelineRow[] = [
      { kind: "group", id: "g", entries: [tool("a", `klein-visualization: ${id}`), tool("b", "INVALID_ARGUMENT: no", "error")] },
      {
        kind: "subagent",
        id: "s",
        subId: "s",
        native: true,
        status: "success",
        startedAt: 0,
        items: [tool("c", `klein-visualization: ${other}`)],
      },
    ];
    expect(turnVisualizations(rows).map((viz) => [viz.id, viz.title])).toEqual([
      [id, "T a"],
      [other, "T c"],
    ]);
  });

  it("puts a frame where Codex referred to one of its visualizations", () => {
    const path = "/home/me/.codex/visualizations/2026/10/16/t/usage.html";
    const html = markdownBlocks(`The cap is $50.\n\nvisualize{"path":"${path}","mode":"wide"}\n\nThat's all.`, false).join("");
    expect(html).toContain(`<div class="viz-block"><span class="viz-slot" data-viz-src="${vizCodexUrl(path)}" data-viz-title="Visualization" data-viz-wide="true"></span></div>`);
    expect(html).toContain("<p>That&#39;s all.</p>");
    expect(fromBase64Url(vizCodexUrl(path).split("/").pop()!)).toBe(path);
    // In the middle of a line too.
    expect(markdownBlocks(`See visualize{"path":"${path}"} here.`, false).join("")).toContain('<span class="viz-slot"');
    expect(codexViz('{"mode":"wide"}')).toBeUndefined();
  });
});
