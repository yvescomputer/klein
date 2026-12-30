import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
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

vi.mock("electron", () => ({
  protocol: {},
  safeStorage: { isEncryptionAvailable: () => false },
}));
const { resolveVizUrl, setVizState, VizHost, vizState } = await import("../src/main/visualizations.js");
const { discardChatVisualizations } = await import("../src/main/viz-cleanup.js");
const { StorageUpkeep } = await import("../src/main/storage.js");
const { WorkspaceStore } = await import("../src/main/store.js");
const { TimelineStore } = await import("../src/main/timelines.js");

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

describe("cleaning deleted chats' visualizations and copied media off the main thread", () => {
  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64")}`;
  const mediaIdOf = (result: ToolResult) => /"id":"([0-9a-f-]{36})"/.exec(text(result))?.[1];

  it("removes deleted chats' visualizations, media, state and seen copies in the storage worker while keeping everything reachable from forks, removed projects, or legacy timelines", async () => {
    const profile = await tempDir("klein-viz-worker-");
    const root = join(profile, "visualizations");
    const bundleDir = await tempDir("klein-viz-worker-bundle-");
    const workerScript = join(bundleDir, "storage-worker.mjs");
    await build({
      entryPoints: [resolve(import.meta.dirname, "../src/main/storage-worker.ts")],
      outfile: workerScript,
      bundle: true,
      platform: "node",
      format: "esm",
    });

    const store = new WorkspaceStore(profile, profile, { worker: true });
    const timelines = new TimelineStore(profile, { worker: true });
    cleanups.push(async () => {
      await timelines.settled();
      timelines.close();
      store.close();
    });
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const p1 = store.ensureProject("/repo1");
    const p2 = store.ensureProject("/repo2");
    const source = store.createChat({ projectId: p1.id, connectionId: "local", provider: "claude", title: "Source" });
    const fork = store.createChat({ projectId: p1.id, connectionId: "local", provider: "claude", title: "Fork", forkedFrom: source.id });
    const restorable = store.createChat({ projectId: p2.id, connectionId: "local", provider: "claude", title: "Restorable" });
    const legacyChat = store.createChat({ projectId: p1.id, connectionId: "local", provider: "claude", title: "Legacy" });

    // Source owns: sharedViz (in fork timeline), soleViz (only in source), sharedMedia (in fork timeline),
    // soleMedia (only in source), sharedSeen (in fork transcript), soleSeen (only in source),
    // restorableViz (referenced by restorable chat in removedProjects), legacyViz (in un-migrated legacy file).
    const sharedViz = idOf(await host.call(source.id, "show_visualization", { title: "Shared", html: "<p>shared</p>" }))!;
    const soleViz = idOf(await host.call(source.id, "show_visualization", { title: "Sole", html: "<p>sole</p>" }))!;
    const restorableViz = idOf(await host.call(source.id, "show_visualization", { title: "Restorable", html: "<p>r</p>" }))!;
    const legacyViz = idOf(await host.call(source.id, "show_visualization", { title: "Legacy", html: "<p>l</p>" }))!;
    await setVizState(root, vizSnapshotUrl(sharedViz), { tab: 1 });
    await setVizState(root, vizSnapshotUrl(soleViz), { tab: 2 });

    const sharedMediaRes = await host.call(source.id, "show_media", { source: png, title: "Shared shot" });
    const sharedMedia = mediaIdOf(sharedMediaRes)!;
    const soleMedia = mediaIdOf(await host.call(source.id, "show_media", { source: png, title: "Sole shot" }))!;

    const sharedSeen = "11111111-2222-4333-8444-555555555555";
    const soleSeen = "22222222-2222-4333-8444-555555555555";
    await mkdir(join(root, "seen"), { recursive: true });
    for (const id of [sharedSeen, soleSeen]) {
      await writeFile(join(root, "seen", `${id}.media`), "png");
      await writeFile(join(root, "seen", `${id}.media.json`), JSON.stringify({ id, chatId: source.id, title: "shot.png", kind: "image", mime: "image/png" }));
    }

    // Also media owned directly by the removed-project chat (must NOT be cleaned on removeProject)
    // and an unrelated file owned by a chat that was NOT deleted (no startup sweep).
    const restorableOwnedViz = idOf(await host.call(restorable.id, "show_visualization", { title: "RemovedProjOwn", html: "<p>rp</p>" }))!;
    const untouchedViz = idOf(await host.call("never-deleted-chat", "show_visualization", { title: "Keep", html: "<p>k</p>" }))!;

    await timelines.write(source.id, [
      { kind: "tool", id: "t1", name: "mcp__klein-visualize__show_visualization", output: `klein-visualization: ${sharedViz}`, status: "success" },
      { kind: "tool", id: "t2", name: "mcp__klein-visualize__show_visualization", output: `klein-visualization: ${soleViz}`, status: "success" },
    ]);
    await timelines.write(fork.id, [
      { kind: "tool", id: "f1", name: "mcp__klein-visualize__show_visualization", output: `klein-visualization: ${sharedViz}`, status: "success" },
      { kind: "tool", id: "f2", name: "mcp__klein-visualize__show_media", output: text(sharedMediaRes), status: "success" },
    ]);
    await timelines.write(restorable.id, [
      { kind: "tool", id: "r1", name: "mcp__klein-visualize__show_visualization", output: `klein-visualization: ${restorableViz}`, status: "success" },
    ]);
    // legacyChat still lives only in a legacy JSON file on disk, not in timelines.db yet.
    await mkdir(join(profile, "timelines"), { recursive: true });
    await writeFile(
      join(profile, "timelines", `${legacyChat.id}.json`),
      JSON.stringify({ version: 2, userOffset: 0, items: [{ kind: "tool", output: `klein-visualization: ${legacyViz}` }] }),
    );
    store.appendMessage(fork.id, {
      role: "assistant",
      text: "Here",
      media: [{ id: sharedSeen, title: "shot.png", kind: "image", source: `klein-media://files/${sharedSeen}`, caption: "", seen: true }],
    });
    // Put p2 in removedProjects (restorable via Undo / Restore Project): must NOT trigger deletion.
    let deletedTriggerCount = 0;
    const upkeep = new StorageUpkeep(profile, workerScript);
    store.onChatsDeleted = () => {
      deletedTriggerCount += 1;
      upkeep.run({ kind: "deleted" });
    };
    store.removeProject(p2.id);
    store.flush();
    expect(deletedTriggerCount).toBe(0);

    // Run worker startup upkeep too: must not sweep removed-project or untouched files.
    upkeep.run({ kind: "start" });

    // Now delete `source` for good.
    store.deleteChat(source.id);
    await timelines.delete(source.id);
    store.flush();
    expect(deletedTriggerCount).toBe(1);

    try {
      await vi.waitFor(() => {
        expect(existsSync(join(root, `${soleViz}.html`))).toBe(false);
        expect(existsSync(join(root, `${soleMedia}.media`))).toBe(false);
        expect(existsSync(join(root, "seen", `${soleSeen}.media`))).toBe(false);
        expect(existsSync(join(root, `${soleViz}.json`))).toBe(false);
        expect(existsSync(join(root, `${soleMedia}.media.json`))).toBe(false);
        expect(existsSync(join(root, "seen", `${soleSeen}.media.json`))).toBe(false);
      }, { timeout: 10_000 });
    } finally {
      await upkeep.stop();
    }

    // Sole files and viz state of the deleted chat are gone.
    expect(existsSync(join(root, `${soleViz}.json`))).toBe(false);
    expect(await vizState(root, vizSnapshotUrl(soleViz))).toBeNull();
    expect(existsSync(join(root, `${soleMedia}.media.json`))).toBe(false);
    expect(existsSync(join(root, "seen", `${soleSeen}.media.json`))).toBe(false);

    // Everything reachable from fork, removed project, legacy timeline, or another chat stays intact.
    expect(existsSync(join(root, `${sharedViz}.html`))).toBe(true);
    expect(await vizState(root, vizSnapshotUrl(sharedViz))).toEqual({ tab: 1 });
    expect(existsSync(join(root, `${sharedMedia}.media`))).toBe(true);
    expect(existsSync(join(root, "seen", `${sharedSeen}.media`))).toBe(true);
    expect(existsSync(join(root, `${restorableViz}.html`))).toBe(true);
    expect(existsSync(join(root, `${restorableOwnedViz}.html`))).toBe(true);
    expect(existsSync(join(root, `${legacyViz}.html`))).toBe(true);
    expect(existsSync(join(root, `${untouchedViz}.html`))).toBe(true);
  });

  it("deletes nothing if referenced ids cannot be read or throw", async () => {
    const profile = await tempDir("klein-viz-unreadable-");
    const root = join(profile, "visualizations");
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const viz = idOf(await host.call("chat-1", "show_visualization", { title: "Keep", html: "<p>keep</p>" }))!;
    expect(await discardChatVisualizations(root, new Set(["chat-1"]), () => undefined)).toBe(0);
    expect(await discardChatVisualizations(root, new Set(["chat-1"]), () => { throw new Error("corrupt"); })).toBe(0);
    // An unreadable legacy timeline file for a surviving chat makes timelines.mediaIds return undefined.
    const survivingId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await mkdir(join(profile, "timelines", `${survivingId}.json`), { recursive: true });
    const timelines = new TimelineStore(profile, { worker: true });
    cleanups.push(async () => {
      await timelines.settled();
      timelines.close();
    });
    expect(timelines.mediaIds(new Set([survivingId]))).toBeUndefined();
    expect(await discardChatVisualizations(root, new Set(["chat-1"]), () => timelines.mediaIds(new Set([survivingId])))).toBe(0);
    expect(existsSync(join(root, `${viz}.html`))).toBe(true);
  });

  it("keeps media referenced only inside cut 100 KB tool and subagent bodies until the fork is also deleted, and aborts on undecodable bodies", async () => {
    const profile = await tempDir("klein-viz-bodies-");
    const root = join(profile, "visualizations");
    const bundleDir = await tempDir("klein-viz-bodies-bundle-");
    const workerScript = join(bundleDir, "storage-worker.mjs");
    await build({
      entryPoints: [resolve(import.meta.dirname, "../src/main/storage-worker.ts")],
      outfile: workerScript,
      bundle: true,
      platform: "node",
      format: "esm",
    });

    const store = new WorkspaceStore(profile, profile, { worker: true });
    const timelines = new TimelineStore(profile, { worker: true });
    const upkeep = new StorageUpkeep(profile, workerScript);
    cleanups.push(async () => {
      await upkeep.stop();
      await timelines.settled();
      timelines.close();
      store.close();
    });
    const host = new VizHost({ root, mcpScript: "x.mjs", platform: "linux" });
    const project = store.ensureProject("/repo-bodies");
    const chatA = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude", title: "Chat A" });
    const forkB = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude", title: "Fork B", forkedFrom: chatA.id });
    const liveFork = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";

    const picTopRes = await host.call(chatA.id, "show_media", { source: png, title: "Top cut pic" });
    const picTop = mediaIdOf(picTopRes)!;
    const picSubRes = await host.call(chatA.id, "show_media", { source: png, title: "Subagent cut pic" });
    const picSub = mediaIdOf(picSubRes)!;
    const picRacingRes = await host.call(chatA.id, "show_media", { source: png, title: "In-flight fork pic" });
    const picRacing = mediaIdOf(picRacingRes)!;

    const padding = "x".repeat(100_000);
    await timelines.write(chatA.id, [
      { kind: "tool", id: "a1", name: "mcp__klein-visualize__show_media", output: text(picTopRes), status: "success" },
      { kind: "tool", id: "a2", name: "mcp__klein-visualize__show_media", output: text(picSubRes), status: "success" },
      { kind: "tool", id: "a3", name: "mcp__klein-visualize__show_media", output: text(picRacingRes), status: "success" },
    ]);
    // Fork B keeps the references ONLY past CUT_LENGTH (200 chars) inside 100 KB non-DRAWN tool outputs
    // (one top-level tool and one nested inside a subagent step), so lighten() moves them into zstd `bodies`.
    await timelines.write(forkB.id, [
      { kind: "tool", id: "b1", name: "bash", toolKind: "shell", input: { command: "echo" }, output: `${padding}\n${text(picTopRes)}`, status: "success" },
      {
        kind: "subagent",
        id: "sub1",
        subId: "sub1",
        native: true,
        status: "success",
        startedAt: 0,
        items: [
          { kind: "tool", id: "b2", name: "bash", toolKind: "shell", input: { command: "echo" }, output: `${padding}\n${text(picSubRes)}`, status: "success" },
        ],
      },
    ]);
    // Confirm neither id appears in the light rows — both live solely in compressed `bodies`.
    const lightB = JSON.stringify((await timelines.readLight(forkB.id))!.items);
    expect(lightB).not.toContain(picTop);
    expect(lightB).not.toContain(picSub);

    // Simulate a fork whose timeline landed in timelines.db before its chat row was flushed to chats.db.
    await timelines.write(liveFork, [
      { kind: "tool", id: "r1", name: "bash", toolKind: "shell", input: { command: "echo" }, output: `${padding}\n${text(picRacingRes)}`, status: "success" },
    ]);
    store.flush();

    // Also give chatA a sole unreferenced picture so we can observe worker completion cleanly.
    const picSole = mediaIdOf(await host.call(chatA.id, "show_media", { source: png, title: "Sole pic" }))!;

    store.onChatsDeleted = () => upkeep.run({ kind: "deleted" });
    store.deleteChat(chatA.id);
    await timelines.delete(chatA.id);
    store.flush();

    await vi.waitFor(() => {
      expect(existsSync(join(root, `${picSole}.media`))).toBe(false);
    }, { timeout: 10_000 });

    // Deleting A keeps all three pictures reachable via fork B's cut bodies and liveFork's in-flight timeline.
    expect(existsSync(join(root, `${picTop}.media`))).toBe(true);
    expect(existsSync(join(root, `${picSub}.media`))).toBe(true);
    expect(existsSync(join(root, `${picRacing}.media`))).toBe(true);

    // Now delete fork B too: picTop and picSub (owned by deleted chat A) are no longer referenced anywhere and must go.
    store.deleteChat(forkB.id);
    await timelines.delete(forkB.id);
    store.flush();
    await vi.waitFor(() => {
      expect(existsSync(join(root, `${picTop}.media`))).toBe(false);
      expect(existsSync(join(root, `${picSub}.media`))).toBe(false);
      expect(existsSync(join(root, `${picTop}.media.json`))).toBe(false);
      expect(existsSync(join(root, `${picSub}.media.json`))).toBe(false);
    }, { timeout: 10_000 });
    // picRacing is still referenced by liveFork's timeline.
    expect(existsSync(join(root, `${picRacing}.media`))).toBe(true);

    // Corrupt a surviving body in timelines.db: mediaIds MUST return undefined and delete nothing.
    // The worker may still be folding the log in, which locks the database.
    await upkeep.stop();
    const sqlite = process.getBuiltinModule("node:sqlite");
    const rawDb = new sqlite.DatabaseSync(join(profile, "timelines.db"));
    try {
      rawDb.prepare("UPDATE bodies SET body = ?").run(Buffer.from([0x00, 0x01, 0x02, 0x03]));
    } finally {
      rawDb.close();
    }
    expect(timelines.mediaIds(new Set([liveFork]), new Set([picRacing]))).toBeUndefined();
    expect(await discardChatVisualizations(root, new Set([chatA.id]), (wanted) => timelines.mediaIds(new Set([liveFork]), wanted))).toBe(0);
    expect(existsSync(join(root, `${picRacing}.media`))).toBe(true);
  });
});
