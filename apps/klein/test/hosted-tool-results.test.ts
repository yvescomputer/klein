import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "@klein-kit/core";
import { SessionHost } from "@klein-kit/server";
import { ChatController } from "../src/chat/controller.js";
import { applyEvents } from "../src/renderer/timeline.js";
import { FakeBackend, FakeSession, flush } from "./chat-fakes.js";
import type { FakeEvent } from "./chat-fakes.js";

const picture = "iVBORw0KGgo+/8AA".repeat(500);
const patch = [{ path: "/repo/a.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-a\n+b" }];

/** Tool calls as the agents report them; a server leaves the pictures out of their results. */
const events: FakeEvent[] = [
  { type: "tool.started", tool: { id: "shot", name: "mcp__klein-computer__click", kind: "mcp", input: { element: "e1" } } },
  { type: "tool.output", toolId: "shot", chunk: "Clicked\n[image]" },
  { type: "tool.completed", toolId: "shot", outcome: "success",
    result: [{ type: "text", text: "Clicked" }, { type: "image", source: { type: "base64", data: picture } }] },
  { type: "tool.started", tool: { id: "read", name: "Read", kind: "file_read", input: { file_path: "/repo/shot.png" } } },
  { type: "tool.output", toolId: "read", chunk: "[image]" },
  { type: "tool.completed", toolId: "read", outcome: "success", result: { type: "image", file: { base64: picture } } },
  // Codex says what a patch touches only once it settles.
  { type: "tool.started", tool: { id: "patch", name: "fileChange", kind: "file_edit", input: { type: "fileChange", changes: [] } } },
  { type: "tool.completed", toolId: "patch", outcome: "success", result: { type: "fileChange", changes: patch } },
  // No output of its own: `klein chat` shows the result's text.
  { type: "tool.started", tool: { id: "quiet", name: "lookup", kind: "other", input: {} } },
  { type: "tool.completed", toolId: "quiet", outcome: "error",
    result: { content: [{ type: "text", text: `Not found\n${"why ".repeat(2000)}` }, { type: "image", data: picture }] } },
];

/** The same events as a phone or paired computer gets them. */
function hosted(sent: AgentEvent[]): AgentEvent[] {
  const host = new SessionHost(new FakeSession({ provider: "claude" }), { maxBufferedEvents: 100, maxSettledTurns: 10, retainClosedMs: 1 },
    { id: "s", externalEvents: true }, () => undefined);
  for (const event of sent) host.receive(event);
  const { frames } = host.attach(() => undefined, 0);
  host.dispose();
  return frames.map((frame) => JSON.parse(JSON.stringify(frame.event)) as AgentEvent);
}

const full = events.map((event, i) => ({ ...event, provider: "claude", sessionId: "s", timestamp: i + 1 }) as AgentEvent);

describe("tool results from a server", () => {
  it("draw the same rows in the window as on the computer they ran on", () => {
    const received = hosted(full);
    expect(JSON.stringify(received)).not.toContain(picture);
    const rows = (list: AgentEvent[]) => applyEvents([], list).map((item) => ({ ...item, id: "" }));
    expect(rows(received)).toEqual(rows(full));
    expect(rows(received)[2]).toMatchObject({ kind: "tool", input: { changes: patch } });
  });

  it("print the same in klein chat", async () => {
    const print = async (list: AgentEvent[]) => {
      const backend = new FakeBackend();
      const chat = new ChatController(backend, { cwd: "/repo", provider: "claude", mode: "ask" }, true);
      await chat.open();
      for (const event of list) backend.session.emit(event as FakeEvent);
      await flush();
      return chat.snapshot().entries.filter((entry) => entry.kind === "tool");
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const entries = await print(hosted(full));
      expect(entries).toEqual(await print(full));
      expect(entries).toHaveLength(4);
      expect(entries[3]).toMatchObject({ output: expect.stringMatching(/^Not found/) });
    } finally {
      vi.useRealTimers();
    }
  });
});
