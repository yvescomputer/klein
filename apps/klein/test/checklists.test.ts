import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChecklistHost } from "../src/main/checklists.js";
import {
  checklistProgress,
  exportChecklistMarkdown,
  formatChecklistForPrompt,
  handoffChecklistPrompt,
  isChecklistTool,
  mergeNativeChecklist,
  parseChecklistBlocks,
  parseMarkdownChecklistInput,
  planChecklistPrompt,
  type ChatChecklist,
  type ChecklistChangeEvent,
} from "../src/shared/checklists.js";
import { applyEvent, type TimelineItem } from "../src/renderer/timeline.js";
import type { AgentEvent } from "@klein-kit/core";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "klein-checklists-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe("shared checklist helpers", () => {
  it("recognizes native and klein-checklist MCP tool names across providers", () => {
    expect(isChecklistTool("TodoWrite")).toBe(true);
    expect(isChecklistTool("TaskCreate")).toBe(true);
    expect(isChecklistTool("TaskUpdate")).toBe(true);
    expect(isChecklistTool("checklist_set")).toBe(true);
    expect(isChecklistTool("checklist_update")).toBe(true);
    expect(isChecklistTool("mcp__klein-checklist__checklist_update")).toBe(true);
    expect(isChecklistTool("mcp_klein-checklist_checklist_set")).toBe(true);
    expect(isChecklistTool("klein-checklist:checklist_get")).toBe(true);
    expect(isChecklistTool("Bash")).toBe(false);
    expect(isChecklistTool("Read")).toBe(false);
  });

  it("computes accurate progress and active step", () => {
    const checklist: ChatChecklist = {
      chatId: "c1",
      title: "Build checklists",
      source: "mcp",
      version: 2,
      agentSyncedVersion: 2,
      updatedAt: 100,
      items: [
        { id: "1", text: "Design schema", status: "completed", updatedAt: 100 },
        { id: "2", text: "Wire MCP server", status: "in_progress", updatedAt: 100 },
        { id: "3", text: "Add tests", status: "pending", updatedAt: 100 },
        { id: "4", text: "Optional polish", status: "skipped", updatedAt: 100 },
      ],
    };
    const progress = checklistProgress(checklist);
    expect(progress.total).toBe(4);
    expect(progress.completed).toBe(1);
    expect(progress.skipped).toBe(1);
    expect(progress.done).toBe(2);
    expect(progress.remaining).toBe(2);
    expect(progress.percent).toBe(50);
    expect(progress.activeStep?.id).toBe("2");
    expect(progress.allDone).toBe(false);
  });

  it("parses and exports markdown checklists with sections, statuses, and notes", () => {
    const parsed = parseMarkdownChecklistInput(
      [
        "# Release v2",
        "## Build",
        "- [x] Compile SDK :: clean",
        "- [/] Bundle app",
        "## Verify",
        "- [!] Fix flaky test",
        "- [-] Skip manual smoke",
        "- [ ] Publish notes",
      ].join("\n"),
    );
    expect(parsed.title).toBe("Release v2");
    expect(parsed.items).toEqual([
      { text: "Compile SDK", status: "completed", group: "Build", note: "clean" },
      { text: "Bundle app", status: "in_progress", group: "Build" },
      { text: "Fix flaky test", status: "blocked", group: "Verify" },
      { text: "Skip manual smoke", status: "skipped", group: "Verify" },
      { text: "Publish notes", status: "pending", group: "Verify" },
    ]);

    const md = exportChecklistMarkdown({
      chatId: "c1",
      title: parsed.title!,
      source: "user",
      version: 1,
      agentSyncedVersion: 0,
      updatedAt: 1,
      items: parsed.items.map((item, idx) => ({ ...item, id: String(idx), status: item.status!, updatedAt: 1 })),
    });
    expect(md).toContain("# Release v2");
    expect(md).toContain("## Build");
    expect(md).toContain("- [x] Compile SDK — clean");
    expect(md).toContain("- [/] Bundle app");
    expect(md).toContain("- [!] Fix flaky test");
  });

  it("extracts only explicit klein-checklist fenced blocks from assistant replies", () => {
    const proseOnly = "Here is a normal list:\n- [ ] Not a checklist update\n- [x] Regular markdown";
    expect(parseChecklistBlocks(proseOnly)).toBeUndefined();

    const withBlock = [
      "Working through the steps now:",
      "```klein-checklist",
      "# Auth refactor",
      "## Backend",
      "- [x] Audit session store",
      "- [/] Rotate signing keys",
      "```",
    ].join("\n");
    const parsed = parseChecklistBlocks(withBlock);
    expect(parsed?.title).toBe("Auth refactor");
    expect(parsed?.items).toEqual([
      { text: "Audit session store", status: "completed", group: "Backend" },
      { text: "Rotate signing keys", status: "in_progress", group: "Backend" },
    ]);
  });

  it("protects user/MCP checklists from being clobbered by native events while syncing matching steps", () => {
    const existing: ChatChecklist = {
      chatId: "c1",
      title: "My Custom Plan",
      source: "user",
      version: 3,
      agentSyncedVersion: 3,
      updatedAt: 10,
      items: [
        { id: "u1", text: "Update API handler", status: "pending", group: "API", note: "Keep backwards compat", updatedAt: 10 },
        { id: "u2", text: "Write migration", status: "pending", group: "DB", updatedAt: 10 },
      ],
    };
    const merged = mergeNativeChecklist(
      "c1",
      existing,
      [
        { text: "Update API handler", status: "completed" },
        { text: "Some unrelated internal todo", status: "in_progress" },
      ],
      20,
      (i) => `n-${i}`,
    );
    expect(merged?.title).toBe("My Custom Plan");
    expect(merged?.items).toHaveLength(2);
    expect(merged?.items[0]?.status).toBe("completed");
    expect(merged?.items[0]?.note).toBe("Keep backwards compat");
    expect(merged?.items[1]?.text).toBe("Write migration");
    expect(merged?.items[1]?.status).toBe("pending");
  });

  it("formats provider-specific prompts for MCP vs non-MCP (Cursor) sessions", () => {
    const checklist: ChatChecklist = {
      chatId: "c1",
      title: "Ship feature",
      source: "user",
      version: 2,
      agentSyncedVersion: 1,
      updatedAt: 10,
      items: [{ id: "1", text: "Add route", status: "pending", updatedAt: 10 }],
    };

    const mcpCtx = formatChecklistForPrompt(checklist, { hasMcp: true });
    expect(mcpCtx).toContain("<klein-checklist-update>");
    expect(mcpCtx).toContain("checklist_update");

    // Once synced, MCP sessions inject zero extra tokens.
    expect(formatChecklistForPrompt({ ...checklist, agentSyncedVersion: 2 }, { hasMcp: true })).toBeUndefined();

    // Non-MCP (Cursor) sessions receive the inline fenced-block protocol.
    const cursorCtx = formatChecklistForPrompt({ ...checklist, agentSyncedVersion: 2 }, { hasMcp: false });
    expect(cursorCtx).toContain("<klein-checklist>");
    expect(cursorCtx).toContain("```klein-checklist```");

    expect(planChecklistPrompt("Add auth", { hasMcp: true })).toContain("checklist_set");
    expect(planChecklistPrompt("Add auth", { hasMcp: false })).toContain("```klein-checklist```");
    expect(handoffChecklistPrompt(checklist)).toContain("Add route");
  });
});

describe("ChecklistHost", () => {
  it("supports MCP tools, persists to disk, and reloads cleanly", async () => {
    const root = await makeTempDir();
    const events: ChecklistChangeEvent[] = [];
    const host = new ChecklistHost({
      root,
      mcpScript: "/unused/checklist-mcp.mjs",
      onChange: (event) => events.push(event),
    });

    const setRes = await host.call("chat-1", "checklist_set", {
      title: "Implement checklists",
      items: [
        { id: "s1", text: "Create shared module", status: "completed", group: "Core" },
        { id: "s2", text: "Wire MCP server", status: "in_progress", group: "Core", files: ["apps/klein/src/main/checklists.ts"] },
        { id: "s3", text: "Build UI", status: "pending", group: "UI" },
      ],
    });
    expect(setRes.isError).toBeUndefined();
    expect(host.get("chat-1")?.items).toHaveLength(3);
    expect(events.length).toBe(1);

    // Incremental update by id and by fuzzy match + add afterId + remove
    const updRes = await host.call("chat-1", "checklist_update", {
      updates: [
        { id: "s2", status: "completed", note: "Tested HTTP & bridge" },
        { match: "build ui", status: "in_progress" },
      ],
      add: [{ text: "Write unit tests", group: "Verify", afterId: "s3" }],
    });
    expect(updRes.isError).toBeUndefined();
    const after = host.get("chat-1")!;
    expect(after.items.map((item) => [item.text, item.status])).toEqual([
      ["Create shared module", "completed"],
      ["Wire MCP server", "completed"],
      ["Build UI", "in_progress"],
      ["Write unit tests", "pending"],
    ]);
    expect(after.items[1]?.note).toBe("Tested HTTP & bridge");

    const getRes = await host.call("chat-1", "checklist_get", {});
    expect(getRes.isError).toBeUndefined();
    expect(getRes.content[0]?.type === "text" ? getRes.content[0].text : "").toContain("Implement checklists");

    await host.close();

    // Reload from disk in a fresh host instance
    const reloaded = new ChecklistHost({ root, mcpScript: "/unused/checklist-mcp.mjs" });
    await reloaded.load();
    const loaded = reloaded.get("chat-1");
    expect(loaded?.title).toBe("Implement checklists");
    expect(loaded?.items).toHaveLength(4);
    expect(loaded?.items[1]?.files).toEqual(["apps/klein/src/main/checklists.ts"]);
    await reloaded.close();
  });

  it("handles Cursor/non-MCP inline blocks, user edits, draft adoption, and cross-provider handoff cloning", async () => {
    const root = await makeTempDir();
    const host = new ChecklistHost({ root, mcpScript: "/unused/checklist-mcp.mjs" });

    // Create checklist on a draft tab before session starts
    host.importMarkdown("draft:t1", "# Cursor task\n- [ ] Step A\n- [ ] Step B");
    const adopted = host.adopt("draft:t1", "chat-cursor");
    expect(adopted?.chatId).toBe("chat-cursor");
    expect(host.get("draft:t1")).toBeNull();

    // Non-MCP turn gets prompt context
    const promptCtx = host.promptContextFor("chat-cursor", { hasMcp: false });
    expect(promptCtx).toContain("Step A");
    expect(promptCtx).toContain("```klein-checklist```");

    // Assistant emits updated fenced block -> Klein parses it live
    const updated = host.applyAssistantText(
      "chat-cursor",
      "Finished step A.\n```klein-checklist\n# Cursor task\n- [x] Step A\n- [/] Step B\n```",
    );
    expect(updated?.items[0]?.status).toBe("completed");
    expect(updated?.items[1]?.status).toBe("in_progress");

    // Clone only remaining items for handoff to another provider
    const cloned = host.clone("chat-cursor", "draft:t2", { onlyRemaining: true });
    expect(cloned?.items).toHaveLength(1);
    expect(cloned?.items[0]?.text).toBe("Step B");

    // User edits trigger sync context on MCP sessions once, then clear
    host.addItem("draft:t2", { text: "Step C" });
    expect(host.promptContextFor("draft:t2", { hasMcp: true })).toContain("Step C");
    expect(host.promptContextFor("draft:t2", { hasMcp: true })).toBeUndefined();

    await host.close();
  });

  it("hides klein-checklist MCP tool calls from the top-level chat timeline", () => {
    const event: AgentEvent = {
      type: "tool.started",
      provider: "claude",
      sessionId: "s1",
      timestamp: 1,
      tool: {
        id: "t1",
        name: "mcp__klein-checklist__checklist_update",
        kind: "mcp",
        input: { updates: [{ id: "1", status: "completed" }] },
      },
    };
    const next: TimelineItem[] = applyEvent([], event);
    expect(next).toHaveLength(0);
  });
});
