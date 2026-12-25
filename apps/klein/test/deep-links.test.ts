import { describe, expect, it } from "vitest";
import type { ConnectionInfo } from "../src/shared/ipc.js";
import {
  findLinkedChat,
  findLinkedServer,
  historyTranscript,
  inputText,
  linksInArgv,
  parseDeepLink,
} from "../src/main/deep-links.js";

describe("parseDeepLink", () => {
  it("reads a chat link, with or without a server", () => {
    expect(parseDeepLink("klein://chat/abc-123")).toEqual({ kind: "chat", id: "abc-123" });
    expect(parseDeepLink("klein://chat/abc-123?server=attic")).toEqual({ kind: "chat", id: "abc-123", server: "attic" });
    expect(parseDeepLink("klein:chat/abc-123")).toEqual({ kind: "chat", id: "abc-123" });
    expect(parseDeepLink("klein://chat?id=abc-123&server=")).toEqual({ kind: "chat", id: "abc-123" });
    expect(parseDeepLink("  KLEIN://Chat/abc  ")).toEqual({ kind: "chat", id: "abc" });
  });

  it("takes a server given as an address", () => {
    const link = `klein://chat/s1?server=${encodeURIComponent("ws://100.64.0.2:12199")}`;
    expect(parseDeepLink(link)).toEqual({ kind: "chat", id: "s1", server: "ws://100.64.0.2:12199" });
  });

  it("refuses what it doesn't know", () => {
    expect(parseDeepLink("klein://chat/").kind).toBe("invalid");
    expect(parseDeepLink("klein://chat/a%20b").kind).toBe("invalid");
    expect(parseDeepLink("klein://delete/everything").kind).toBe("invalid");
    expect(parseDeepLink("https://example.com/chat/abc").kind).toBe("invalid");
    expect(parseDeepLink("not a link").kind).toBe("invalid");
    expect(parseDeepLink("klein://connect?url=wss://x&token=t")).toMatchObject({ kind: "invalid", reason: expect.stringContaining("phone") });
  });
});

describe("linksInArgv", () => {
  it("picks the links out of a command line", () => {
    expect(linksInArgv(["/opt/Klein/klein", "--password-store=basic", "klein://chat/a", "/home/me/repo", "Klein:chat/b"]))
      .toEqual(["klein://chat/a", "Klein:chat/b"]);
  });
});

const connections: ConnectionInfo[] = [
  { id: "local", kind: "local", label: "This computer", status: "connected" },
  { id: "srv-1", kind: "remote", label: "Attic", url: "ws://attic.tail1234.ts.net:12199", status: "connected" },
  { id: "srv-2", kind: "remote", label: "PC", url: "wss://10.0.0.5:12199/", status: "closed" },
  { id: "srv-3", kind: "remote", label: "Other", url: "wss://10.0.0.5:12200", status: "closed" },
];

describe("findLinkedServer", () => {
  it("finds a server by id, label, address or its only host name", () => {
    expect(findLinkedServer(connections, "srv-2")?.id).toBe("srv-2");
    expect(findLinkedServer(connections, "attic")?.id).toBe("srv-1");
    expect(findLinkedServer(connections, "wss://10.0.0.5:12199")?.id).toBe("srv-2");
    expect(findLinkedServer(connections, "attic.tail1234.ts.net")?.id).toBe("srv-1");
  });

  it("never picks this computer, or one of two servers on a host", () => {
    expect(findLinkedServer(connections, "local")).toBeUndefined();
    expect(findLinkedServer(connections, "This computer")).toBeUndefined();
    expect(findLinkedServer(connections, "10.0.0.5")).toBeUndefined();
    expect(findLinkedServer(connections, "nowhere")).toBeUndefined();
  });
});

describe("findLinkedChat", () => {
  const chats = [
    { id: "c1", connectionId: "local" },
    { id: "c2", connectionId: "srv-1", hostedSessionId: "s1" },
    { id: "c3", connectionId: "srv-2", hostedSessionId: "s1" },
  ];

  it("finds a chat by its id, then by the session it holds", () => {
    expect(findLinkedChat(chats, "c1")?.id).toBe("c1");
    expect(findLinkedChat(chats, "s1")?.id).toBe("c2");
    expect(findLinkedChat(chats, "s1", "srv-2")?.id).toBe("c3");
  });

  it("keeps to the named server", () => {
    expect(findLinkedChat(chats, "c1", "srv-1")).toBeUndefined();
    expect(findLinkedChat(chats, "s9")).toBeUndefined();
  });
});

describe("historyTranscript", () => {
  it("preserves the older local prefix when the legacy server only has the most recent turns", () => {
    const previous = [
      { role: "user" as const, text: "Same", turnId: "one" },
      { role: "assistant" as const, text: "First", turnId: "one" },
      { role: "user" as const, text: "Same", turnId: "two" },
    ];
    const history = { seq: 30, turns: [{ turnId: "two", input: "Same", reply: "Second" }] };
    expect(historyTranscript(history, previous)).toEqual([
      ...previous, { role: "assistant", text: "Second", turnId: "two" },
    ]);
  });

  it("turns a session's settled turns and running prompt into messages", () => {
    expect(
      historyTranscript({
        seq: 42,
        turns: [
          { turnId: "t1", input: "Fix the login bug", reply: "Fixed it in auth.ts." },
          { turnId: "t2", input: [{ type: "text", text: "Now this one" }, { type: "image", path: "/tmp/up/shot.png" }], error: "rate limited" },
          { turnId: "t3", reply: "Picked up where we left off." },
        ],
        activeTurnId: "t4",
        activeInput: "Add a test",
      }),
    ).toEqual([
      { role: "user", text: "Fix the login bug", turnId: "t1" },
      { role: "assistant", text: "Fixed it in auth.ts.", turnId: "t1" },
      { role: "user", text: "Now this one\n\nAttached: shot.png", turnId: "t2" },
      { role: "assistant", text: "The turn failed: rate limited", turnId: "t2" },
      { role: "assistant", text: "Picked up where we left off.", turnId: "t3" },
      { role: "user", text: "Add a test", turnId: "t4" },
    ]);
  });

  it("leaves out empty prompts and replies", () => {
    expect(historyTranscript({ seq: 1, turns: [{ turnId: "t1", input: "  ", reply: "" }] })).toEqual([]);
    expect(inputText([{ type: "file", path: "C:\\work\\notes.md" }])).toBe("Attached: notes.md");
  });

  it("keeps steered prompts in settled and active turns", () => {
    expect(
      historyTranscript({
        seq: 10,
        turns: [
          {
            turnId: "t1",
            input: "First",
            steered: [{ turnId: "t1b", input: "Actually do B" }],
            reply: "Done B.",
          },
        ],
        activeTurnId: "t2",
        activeInput: "Second",
        activeSteers: [{ turnId: "t2b", input: "Wait, check tests" }],
      }),
    ).toEqual([
      { role: "user", text: "First", turnId: "t1" },
      { role: "user", text: "Actually do B", turnId: "t1b" },
      { role: "assistant", text: "Done B.", turnId: "t1" },
      { role: "user", text: "Second", turnId: "t2" },
      { role: "user", text: "Wait, check tests", turnId: "t2b" },
    ]);
  });
});
