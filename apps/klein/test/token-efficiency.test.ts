import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BrowserRunner,
  compactTree,
  instructionsFor,
  McpServer,
  toolsFor,
  type AtspiNode,
  type BrowserCallContext,
  type BrowserHub,
  type JsonRpcResponse,
  type ToolDefinition,
} from "@klein-kit/computer";
import { CHECKLIST_INSTRUCTIONS, CHECKLIST_TOOLS } from "../src/checklist-mcp/tools.js";
import { ChecklistHost } from "../src/main/checklists.js";
import { conversationBlock } from "../src/main/handoff.js";
import { LiveUiHost } from "../src/main/live-ui.js";
import { PAIRED_INSTRUCTIONS, PAIRED_TOOLS } from "../src/main/paired-computer.js";
import { SCREEN_INSTRUCTIONS, SCREEN_TOOL } from "../src/main/screen-handoff.js";
import { textSessionOptions } from "../src/main/text-model.js";
import { SITES_INSTRUCTIONS, SITES_TOOLS } from "../src/sites-mcp/tools.js";
import { THREAD_TOOLS, THREADS_INSTRUCTIONS } from "../src/threads-mcp/tools.js";
import { UI_INSTRUCTIONS, UI_TOOLS } from "../src/ui-mcp/tools.js";
import { VIZ_INSTRUCTIONS, VIZ_TOOLS } from "../src/visualize-mcp/tools.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function measureMcpServer(name: string, instructions: string, tools: readonly ToolDefinition<string>[]) {
  const sent: JsonRpcResponse[] = [];
  const server = new McpServer({
    name,
    version: "1.0.0",
    instructions,
    tools,
    call: async () => ({ content: [] }),
    send: (msg) => {
      if (!Array.isArray(msg)) sent.push(msg);
    },
  });
  await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const init = sent.find((r) => r.id === 1)?.result as { instructions?: string };
  const list = sent.find((r) => r.id === 2)?.result as { tools: Array<Record<string, unknown>> };
  const instBytes = Buffer.byteLength(init.instructions ?? "");
  const schemaBytes = Buffer.byteLength(JSON.stringify(list.tools));
  return { tools: list.tools, instBytes, schemaBytes, totalBytes: instBytes + schemaBytes };
}

/** Rough token cost matching Anthropic/OpenAI standard image + text accounting (~4 chars/tok, ~1600 tok/1280x800 image). */
function estimateTokens(result: { content: Array<{ type: string; text?: string; data?: string }> }): number {
  let tokens = 0;
  for (const part of result.content) {
    if (part.type === "text" && part.text) tokens += Math.ceil(part.text.length / 4);
    else if (part.type === "image") tokens += 1600;
  }
  return tokens;
}

describe("Token efficiency guarantees", () => {
  it("compresses all 6 built-in MCP server wire payloads with zero tool loss and clean wire schemas", async () => {
    const linuxComputer = await measureMcpServer(
      "klein-computer",
      instructionsFor("linux"),
      toolsFor("linux"),
    );
    const macComputer = await measureMcpServer(
      "klein-computer",
      instructionsFor("macos"),
      toolsFor("macos"),
    );
    const pairedExtra = await measureMcpServer("klein-computer-paired", PAIRED_INSTRUCTIONS, PAIRED_TOOLS);
    const screenExtra = await measureMcpServer("klein-computer-screen", SCREEN_INSTRUCTIONS, [SCREEN_TOOL]);
    const ui = await measureMcpServer("klein-ui", UI_INSTRUCTIONS, UI_TOOLS);
    const threads = await measureMcpServer("klein-threads", THREADS_INSTRUCTIONS, THREAD_TOOLS);
    const checklist = await measureMcpServer("klein-checklist", CHECKLIST_INSTRUCTIONS, CHECKLIST_TOOLS);
    const visualize = await measureMcpServer("klein-visualize", VIZ_INSTRUCTIONS, VIZ_TOOLS);
    const sites = await measureMcpServer("klein-sites", SITES_INSTRUCTIONS, SITES_TOOLS);

    // Zero tools removed: exact feature parity.
    expect(linuxComputer.tools).toHaveLength(35);
    expect(macComputer.tools).toHaveLength(36);
    expect(pairedExtra.tools).toHaveLength(3);
    expect(ui.tools).toHaveLength(10);
    expect(threads.tools).toHaveLength(14);
    expect(checklist.tools).toHaveLength(4);
    expect(visualize.tools).toHaveLength(2);
    expect(sites.tools).toHaveLength(2);

    // Wire hygiene: no false boolean hints, no duplicate top-level title, no additionalProperties: false.
    const allTools = [
      ...linuxComputer.tools,
      ...ui.tools,
      ...threads.tools,
      ...checklist.tools,
      ...visualize.tools,
      ...sites.tools,
    ];
    for (const tool of allTools) {
      expect(tool).not.toHaveProperty("title");
      const ann = tool["annotations"] as Record<string, unknown>;
      expect(typeof ann["title"]).toBe("string");
      for (const [k, v] of Object.entries(ann)) {
        if (k.endsWith("Hint")) expect(v).toBe(true);
      }
      expect(JSON.stringify(tool["inputSchema"])).not.toContain('"additionalProperties":false');
    }

    // Verified baseline wire bytes before optimization:
    // Linux: ~81,600 B (computer 31,981 + ui 26,394 + threads ~9,800 + checklist 5,216 + viz 4,882 + sites 2,642)
    // macOS: ~86,600 B
    const linuxTotal =
      linuxComputer.totalBytes + ui.totalBytes + threads.totalBytes + checklist.totalBytes + visualize.totalBytes + sites.totalBytes;
    const macTotal =
      macComputer.totalBytes + ui.totalBytes + threads.totalBytes + checklist.totalBytes + visualize.totalBytes + sites.totalBytes;

    expect(ui.totalBytes).toBeLessThan(3_600); // > 7.3x reduction vs 26,394 B baseline
    expect(linuxTotal).toBeLessThan(27_200); // 3.0x raw wire reduction even before provider deferral
    expect(macTotal).toBeLessThan(29_000);
    expect(pairedExtra.totalBytes).toBeLessThan(1_140); // > 2x vs 2,280 B baseline
    expect(screenExtra.tools).toHaveLength(1);
    expect(screenExtra.totalBytes).toBeLessThan(620);
  });

  it("configures isolated text-only background sessions for Claude, Codex, and Pi", () => {
    for (const provider of ["claude", "codex", "pi"] as const) {
      const opts = textSessionOptions(provider, "small", "Write a 4-word title.");
      expect(opts.mcpServers).toEqual([]);
      expect(opts.permissionMode).toBe("read-only");
      expect(opts.providerOptions).toEqual({ ephemeral: true, textOnly: true });
    }
  });

  it("achieves >= 5x token reduction across a 10-step browser_read loop via element/text diffing and screenshot dedup", async () => {
    const baseElements = Array.from(
      { length: 120 },
      (_, i) => `r${i + 1} button "Item ${i + 1} Action" @${(i % 5) * 200},${Math.floor(i / 5) * 40} 180x32`,
    );
    const baseTextLines = Array.from(
      { length: 90 },
      (_, i) => `Row ${i + 1}: Order #${1000 + i} — status pending — total $${(i + 1) * 12}.00`,
    );
    const sameShot = Buffer.from("frame-a".repeat(200)).toString("base64");
    const altShot = Buffer.from("frame-b".repeat(200)).toString("base64");

    let step = 0;
    const fakeHub = {
      call: async (method: string) => {
        if (method === "tabs.info") return { tab: 7, url: "https://app.example.test/orders", title: "Orders" };
        if (method === "page.read") {
          const elements = [...baseElements];
          const textLines = [...baseTextLines];
          // Realistic mutation: 1 element & 1 status line change on even steps; unchanged verification on odd steps.
          if (step > 0) {
            const idx = Math.floor(step / 2);
            elements[idx] = `r${idx + 1} button "Item ${idx + 1} Done" [disabled] @${(idx % 5) * 200},${Math.floor(idx / 5) * 40} 180x32`;
            textLines[idx] = `Row ${idx + 1}: Order #${1000 + idx} — status completed — total $${(idx + 1) * 12}.00`;
          }
          const text = textLines.join("\n");
          // Frame changes only on steps 0 and 4 (remaining reads see unchanged screenshot bytes).
          const shot = step >= 4 ? altShot : sameShot;
          return {
            tab: 7,
            rev: step + 1,
            url: "https://app.example.test/orders",
            title: "Orders",
            scale: 1,
            viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, pageHeight: 3200 },
            elements,
            text,
            text_length: text.length,
            screenshot: { data: shot, mimeType: "image/jpeg", width: 1280, height: 800 },
          };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as BrowserHub;

    const ctx: BrowserCallContext = {
      chat: { id: "bench-chat", title: "Bench" },
      signal: new AbortController().signal,
      notes: {},
      ensureSite: async () => {},
      approveUpload: async () => true,
      mayAct: () => {},
      setLastAction: () => {},
    };

    // Baseline: diff disabled (prior Klein behavior: full elements + full text + full JPEG every step)
    const baselineRunner = new BrowserRunner(() => fakeHub);
    let baselineTokens = 0;
    for (step = 0; step < 10; step += 1) {
      const res = await baselineRunner.run(ctx, "browser_read", {
        tab: 7,
        include_text: true,
        include_screenshot: true,
        diff: false,
        text_offset: 0,
        max_text: 8000,
      });
      baselineTokens += estimateTokens(res);
    }

    // Optimized: diff enabled (new default)
    const diffRunner = new BrowserRunner(() => fakeHub);
    let optimizedTokens = 0;
    let omittedScreenshots = 0;
    for (step = 0; step < 10; step += 1) {
      const res = await diffRunner.run(ctx, "browser_read", {
        tab: 7,
        include_text: true,
        include_screenshot: true,
        diff: true,
        text_offset: 0,
        max_text: 8000,
      });
      if (!res.content.some((c) => c.type === "image")) omittedScreenshots += 1;
      optimizedTokens += estimateTokens(res);
    }

    expect(omittedScreenshots).toBe(8);
    expect(baselineTokens / optimizedTokens).toBeGreaterThanOrEqual(5);
  });

  it("compacts AT-SPI trees by stripping noisy default states and reducing indentation", () => {
    const nodes: AtspiNode[] = Array.from({ length: 120 }, (_, i) => ({
      path: [0, Math.floor(i / 4), i % 4],
      depth: (i % 6) + 1,
      role: i % 3 === 0 ? "push button" : i % 3 === 1 ? "text" : "label",
      name: `Control ${i}`,
      states: ["enabled", "sensitive", "visible", "showing", "focusable", ...(i === 5 ? ["focused"] : [])],
      frame: [10, i * 24, 140, 22],
    }));

    // Old formatting: 2-space indent + all 5 always-on default states repeated on every node
    const legacy = nodes
      .map((n, i) => `${"  ".repeat(n.depth ?? 0)}e${i} ${n.role} ${JSON.stringify(n.name)} [${n.states!.join(",")}] @${n.frame!.join(",")}`)
      .join("\n");
    const compact = compactTree(nodes, (n) => `e${nodes.indexOf(n)}`, (f) => f);

    expect(compact).toContain("[focused]");
    expect(compact).not.toContain("enabled,sensitive");
    expect(legacy.length / compact.length).toBeGreaterThan(1.7);
  });

  it("achieves >= 10x response token reduction across a 20-step checklist workflow", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-bench-checklist-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const host = new ChecklistHost({ root: dir, mcpScript: "/unused" });
    cleanups.push(() => host.close());

    const items = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i + 1}`,
      text: `Implement subsystem component #${i + 1} with tests and docs`,
      status: "pending" as const,
      group: `Phase ${Math.floor(i / 5) + 1}`,
    }));

    const setRes = await host.call("chat-bench", "checklist_set", { title: "Major Refactor", items });
    let actualChars = (setRes.content[0] as { text: string }).text.length;

    // Baseline: pretty-printed JSON echoing all 20 items on checklist_set + every single checklist_update
    const legacyFullItemPayload = JSON.stringify(
      { ok: true, title: "Major Refactor", progress: "1/20", items: items.map(({ id, text, status }) => ({ id, text, status })) },
      null,
      2,
    );
    const baselineChars = legacyFullItemPayload.length * 16;

    for (let i = 1; i <= 15; i += 1) {
      const upd = await host.call("chat-bench", "checklist_update", {
        updates: [{ id: `s${i}`, status: "completed" }],
      });
      actualChars += (upd.content[0] as { text: string }).text.length;
    }

    // Full checklist state is still 100% preserved
    const finalGet = await host.call("chat-bench", "checklist_get", {});
    const parsed = JSON.parse((finalGet.content[0] as { text: string }).text) as { items: Array<{ status: string }> };
    expect(parsed.items.filter((i) => i.status === "completed")).toHaveLength(15);
    expect(baselineChars / actualChars).toBeGreaterThanOrEqual(10);
  });

  it("deduplicates KLEIN_UI_REFERENCE across repeat inspect_ui calls and uses compact JSON", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-bench-ui-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const host = new LiveUiHost({ root: dir, mcpScript: "/unused", onChange: () => {} });
    cleanups.push(() => host.close());

    const first = await host.call("chat-1", "inspect_ui", {}, dir, "ask");
    const second = await host.call("chat-1", "inspect_ui", {}, dir, "ask");
    const forced = await host.call("chat-1", "inspect_ui", { includeReference: true }, dir, "ask");

    const t1 = (first.content[0] as { text: string }).text;
    const t2 = (second.content[0] as { text: string }).text;
    const t3 = (forced.content[0] as { text: string }).text;

    expect(JSON.parse(t1)).toHaveProperty("reference.surfaceFields");
    expect(JSON.parse(t1)).toHaveProperty("reference.actions");
    expect(JSON.parse(t2)).not.toHaveProperty("reference");
    expect(JSON.parse(t3)).toHaveProperty("reference");
    // Compact JSON (no pretty-print newlines)
    expect(t1).not.toContain("\n  ");
    // 5 repeat inspect_ui calls vs sending pretty-printed reference every time -> > 4x smaller
    const prettyFirstBytes = JSON.stringify(JSON.parse(t1), null, 2).length;
    expect((prettyFirstBytes * 5) / (t1.length + t2.length * 4)).toBeGreaterThanOrEqual(4);
  });

  it("strips stale injected <thread> and <klein-checklist-update> wrappers during conversation handoff", () => {
    const injectedThread =
      '[Referenced Klein thread “Old Chat” (thread id t9). Latest messages:]\n' +
      `<thread id="t9">\n<message role="assistant">\n${"A".repeat(6000)}\n</message>\n</thread>\n\n` +
      `<klein-checklist-update>\n${"- [ ] Step\n".repeat(40)}</klein-checklist-update>\n\n` +
      "Fix the retry bug";

    const block = conversationBlock([
      { role: "user", text: "Fix the retry bug", sent: injectedThread },
      { role: "assistant", text: "Fixed it in fetch.ts." },
    ]);

    expect(block).toContain("Fix the retry bug");
    expect(block).toContain("Fixed it in fetch.ts.");
    expect(block).not.toContain("<thread");
    expect(block).not.toContain("<klein-checklist-update");
    expect(injectedThread.length / block.length).toBeGreaterThan(20);
  });
});
