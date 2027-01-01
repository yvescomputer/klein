import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { NO_PROJECT } from "../src/shared/ipc.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The keyring: off unless a test turns it on; `lost` means it can't decrypt
 * what it wrote before. `asked` counts availability checks.
 */
const keyring = vi.hoisted(() => ({ available: false, lost: false, asked: 0 }));

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => {
      keyring.asked += 1;
      return keyring.available;
    },
    encryptString: (value: string) => Buffer.from(`enc:${value}`),
    decryptString: (value: Buffer) => {
      const text = value.toString();
      if (keyring.lost || !text.startsWith("enc:")) throw new Error("Error while decrypting the ciphertext");
      return text.slice(4);
    },
  },
}));

const { writeAtomic } = await import("../src/main/store.js");
const { WorkspaceStore, removeProfile } = await import("./stores.js");

let dir: string;
const file = () => join(dir, "workspace.json");
const backup = () => join(dir, "workspace.json.bak");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "klein-store-"));
  keyring.available = false;
  keyring.lost = false;
  keyring.asked = 0;
});

afterEach(() => removeProfile(dir));

/** A store with one project, flushed twice so both the file and its backup exist. */
function seeded(): void {
  const store = new WorkspaceStore(dir);
  store.ensureProject("/work/alpha");
  store.flush();
  store.ensureProject("/work/beta");
  store.flush();
}

it.each(["tabs", "sidebar"])("retires the %s preference without losing open chats", (tabLayout) => {
  seeded();
  const saved = readJson(file());
  saved.settings = { tabLayout, theme: "dark" };
  saved.layout = { tabs: [{ id: "a", projectId: saved.projects[0].id }], activeTabId: "a", chatsHidden: true };
  writeFileSync(file(), JSON.stringify(saved));
  const store = new WorkspaceStore(dir);
  expect(store.layout()).toEqual({ ...saved.layout, chatsHidden: tabLayout === "sidebar" });
  expect(store.settings()).not.toHaveProperty("tabLayout");
  expect(store.settings().theme).toBe("dark");
});

it("keeps unread marks across a restart and drops them on read", () => {
  const store = new WorkspaceStore(dir);
  const tab = { id: "a", projectId: "p", connectionId: "local", chatId: "c" };
  const saved = { ...tab, unread: true, unreadEnd: "failed" as const };
  store.saveLayout({ tabs: [saved] });
  store.flush();
  const restored = new WorkspaceStore(dir);
  expect(restored.layout().tabs).toEqual([saved]);
  restored.saveLayout({ tabs: [{ ...saved, unread: false }] });
  restored.flush();
  expect(readJson(file()).layout.tabs).toEqual([tab]);
});

it("ignores broken unread metadata without losing otherwise valid tabs", () => {
  seeded();
  const saved = readJson(file());
  const tab = { id: "a", projectId: "p", connectionId: "local", chatId: "c" };
  saved.layout.tabs = [
    { ...tab, unread: "true", unreadEnd: "failed" },
    { ...tab, id: "b", unread: true, unreadEnd: "bogus" },
  ];
  writeFileSync(file(), JSON.stringify(saved));
  expect(new WorkspaceStore(dir).layout().tabs).toEqual([tab, { ...tab, id: "b", unread: true }]);
});

it("keeps independent chat folders across restarts without registering projects", () => {
  const store = new WorkspaceStore(dir);
  const input = { projectId: NO_PROJECT, connectionId: "local", provider: "pi", transcript: [{ role: "user", text: "hello" }] } as const;
  const create = (scratchId: string) => store.createChat({ ...input, scratchId, transcript: [...input.transcript] });
  const first = create("first");
  const other = create("second");
  const fork = create("first");
  expect(store.chatProject(first)?.path).toBe(join(dir, "chats", "first"));
  expect(store.chatProject(other)?.path).not.toBe(store.chatProject(first)?.path);
  expect(() => store.scratchProject("../outside")).toThrow();
  store.deleteChat(first.id);
  store.flush();
  const reopened = new WorkspaceStore(dir);
  expect(reopened.projects()).toEqual([]);
  expect(reopened.scratchInUse("first")).toBe(true);
  expect(reopened.chatProject(reopened.chat(fork.id)!)?.path).toBe(join(dir, "chats", "first"));
  expect(reopened.chatProject({ ...other, connectionId: "remote" })).toBeUndefined();
});

describe("WorkspaceStore background settings", () => {
  it("keeps an older ASCII background's look while supplying the new defaults", () => {
    const store = new WorkspaceStore(dir);
    store.flush();
    const saved = readJson(file());
    saved.settings = { backdrop: { image: "wh-abc123", style: "mono", density: "fine", strength: 0.65 } };
    writeFileSync(file(), JSON.stringify(saved));

    expect(new WorkspaceStore(dir).settings().backdrop).toEqual({
      enabled: true,
      image: "wh-abc123",
      rendering: "ascii",
      style: "mono",
      density: "fine",
      blur: "content",
      strength: 0.65,
      dim: 0,
    });
  });

  it.each([true, false])("restores the wallpaper and its controls after restart with enabled=%s", (enabled) => {
    const store = new WorkspaceStore(dir);
    const settings = store.settings();
    const backdrop = { ...settings.backdrop, enabled, image: "wh-abc123", rendering: "image" as const, dim: 0.55, blur: "full" as const };
    store.saveSettings({ ...settings, backdrop });
    store.flush();

    expect(new WorkspaceStore(dir).settings().backdrop).toEqual(backdrop);
  });
});

describe("WorkspaceStore appearance presets", () => {
  it("starts with none, restores a saved look, and drops one that isn't", () => {
    const store = new WorkspaceStore(dir);
    expect(store.settings().presets).toEqual([]);
    const preset = {
      id: "night",
      name: "Night",
      theme: "dark" as const,
      colorTheme: "klein",
      backdrop: { ...store.settings().backdrop, image: "wh-night", rendering: "ascii" as const },
    };
    store.saveSettings({ ...store.settings(), presets: [preset] });
    store.flush();
    expect(new WorkspaceStore(dir).settings().presets).toEqual([preset]);

    const saved = readJson(file());
    saved.settings.presets = [preset, { id: "night", name: "Duplicate" }, { name: "Missing id" }, null];
    writeFileSync(file(), JSON.stringify(saved));
    expect(new WorkspaceStore(dir).settings().presets).toEqual([preset]);
  });
});

describe("WorkspaceStore permission defaults", () => {
  it("uses Auto when nothing is saved, keeps every saved default and leaves saved chats alone", () => {
    const store = new WorkspaceStore(dir);
    expect(store.settings().defaultMode).toBe("accept-edits");
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.updateChat(chat.id, { mode: "read-only" });
    for (const defaultMode of ["read-only", "ask", "accept-edits", "full-auto"] as const) {
      store.saveSettings({ ...store.settings(), defaultMode });
      store.flush();
      const reopened = new WorkspaceStore(dir);
      expect(reopened.settings().defaultMode).toBe(defaultMode);
      expect(readJson(join(dir, "cli-defaults.json")).mode).toBe(defaultMode);
      expect(reopened.chat(chat.id)?.mode).toBe("read-only");
    }
  });
});

describe("WorkspaceStore chat models", () => {
  it("persists one default and rejects invalid providers and model IDs", () => {
    const store = new WorkspaceStore(dir);
    expect(store.settings().defaultModel).toBeNull();
    const defaultModel = { provider: "claude", model: "sonnet" } as const;
    store.saveSettings({ ...store.settings(), defaultModel, defaultEffort: "high" });
    store.flush();
    expect(new WorkspaceStore(dir).settings()).toMatchObject({ defaultModel, defaultEffort: "high" });
    expect(readJson(join(dir, "cli-defaults.json"))).toMatchObject({ ...defaultModel, effort: "high" });
    const saved = readJson(file());
    for (const choice of [{ provider: "bad", model: "test" }, { provider: "pi", model: " " }, { provider: "cursor", model: "x".repeat(301) }]) {
      saved.settings.defaultModel = choice;
      writeFileSync(file(), JSON.stringify(saved));
      expect(new WorkspaceStore(dir).settings().defaultModel).toBeNull();
    }
  });

  it("migrates legacy defaults using the most recent local agent and respects a later reset", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.flush();
    const saved = readJson(file());
    saved.settings = { defaultModels: { codex: "gpt-6", claude: " sonnet ", other: "bad" } };
    writeFileSync(file(), JSON.stringify(saved));
    const loaded = new WorkspaceStore(dir);
    expect(loaded.settings().defaultModel).toEqual({ provider: "claude", model: "sonnet" });
    loaded.flush();
    expect(readJson(file()).settings).toEqual({ defaultModel: { provider: "claude", model: "sonnet" } });
    loaded.saveSettings({ ...loaded.settings(), defaultModel: null });
    loaded.flush();
    expect(readJson(file()).settings).not.toHaveProperty("defaultModels");
    expect(new WorkspaceStore(dir).settings().defaultModel).toBeNull();
  });

  it("does not bring a hidden legacy default back into the picker", () => {
    const store = new WorkspaceStore(dir);
    store.ensureProject("/work/alpha");
    store.flush();
    const saved = readJson(file());
    saved.settings = { defaultModels: { codex: "gpt-6" }, hiddenModels: { codex: ["gpt-6"] } };
    writeFileSync(file(), JSON.stringify(saved));
    const loaded = new WorkspaceStore(dir);
    expect(loaded.settings().defaultModel).toBeNull();
    loaded.flush();
  });

  it("shows every model until some are hidden, and drops a list that isn't ids", () => {
    const store = new WorkspaceStore(dir);
    expect(store.settings().hiddenModels).toEqual({});
    store.saveSettings({ ...store.settings(), hiddenModels: { claude: ["opus", "haiku"] } });
    store.flush();
    expect(new WorkspaceStore(dir).settings().hiddenModels).toEqual({ claude: ["opus", "haiku"] });

    const saved = readJson(file());
    saved.settings.hiddenModels = { codex: ["gpt-6.1-sol", 1], other: ["x"] };
    writeFileSync(file(), JSON.stringify(saved));
    expect(new WorkspaceStore(dir).settings().hiddenModels).toEqual({ codex: ["gpt-6.1-sol"] });
  });
});

describe("WorkspaceStore pinned models", () => {
  it("keeps them, in order, over a restart", () => {
    const store = new WorkspaceStore(dir);
    expect(store.settings().pinnedModels).toEqual([]);
    const pinnedModels = [{ provider: "codex" as const, model: "gpt-6.1-sol" }, { provider: "claude" as const, model: "opus" }];
    store.saveSettings({ ...store.settings(), pinnedModels });
    store.flush();
    expect(new WorkspaceStore(dir).settings().pinnedModels).toEqual(pinnedModels);
  });
});

describe("WorkspaceStore composer settings", () => {
  it("keeps Vim mode off for older settings and restores an explicit choice", () => {
    const store = new WorkspaceStore(dir);
    store.flush();
    const saved = readJson(file());
    saved.settings = { notifications: false };
    writeFileSync(file(), JSON.stringify(saved));
    const reopened = new WorkspaceStore(dir);
    expect(reopened.settings().composerVimMode).toBe(false);
    expect(reopened.settings().censorSwearWords).toBe(true);
    reopened.saveSettings({ ...reopened.settings(), composerVimMode: true, censorSwearWords: false });
    reopened.flush();
    const after = new WorkspaceStore(dir).settings();
    expect(after.composerVimMode).toBe(true);
    expect(after.censorSwearWords).toBe(false);
  });
});

describe("WorkspaceStore persistence", () => {
  it("starts fresh when nothing is on disk", () => {
    const store = new WorkspaceStore(dir);
    expect(store.loadState).toBe("fresh");
    expect(store.projects()).toEqual([]);
  });

  it("writes atomically, leaving no temp files and keeping the previous version as .bak", () => {
    seeded();
    expect(readJson(file()).projects.map((p: { path: string }) => p.path)).toEqual([
      "/work/alpha",
      "/work/beta",
    ]);
    expect(readJson(backup()).projects.map((p: { path: string }) => p.path)).toEqual([
      "/work/alpha",
    ]);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    const reopened = new WorkspaceStore(dir);
    expect(reopened.loadState).toBe("loaded");
    expect(reopened.projects()).toHaveLength(2);
  });

  it("recovers from the backup when the primary file is corrupt, and keeps the damaged copy", () => {
    seeded();
    writeFileSync(file(), '{"version": 2, "projects": [');

    const store = new WorkspaceStore(dir);
    expect(store.loadState).toBe("recovered");
    expect(store.projects().map((project) => project.path)).toEqual(["/work/alpha"]);
    const aside = readdirSync(dir).filter((name) => name.startsWith("workspace.json.corrupt-"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, aside[0]!), "utf8")).toBe('{"version": 2, "projects": [');
  });

  it("recovers from the backup when the primary file is missing (crash mid-rotation)", () => {
    seeded();
    rmSync(file());
    const store = new WorkspaceStore(dir);
    expect(store.loadState).toBe("recovered");
    expect(store.projects()).toHaveLength(1);
  });

  it("moves an unrecoverable file aside instead of overwriting it with an empty workspace", () => {
    writeFileSync(file(), "not json at all");
    writeFileSync(backup(), "\u0000\u0000");

    const store = new WorkspaceStore(dir);
    expect(store.loadState).toBe("corrupt");
    expect(store.corruptPath).toMatch(/workspace\.json\.corrupt-\d+$/);
    expect(store.projects()).toEqual([]);

    // Later saves write a new file; the damaged original is untouched.
    store.ensureProject("/work/new");
    store.flush();
    store.flush();
    expect(readFileSync(store.corruptPath!, "utf8")).toBe("not json at all");
    expect(readJson(file()).projects).toHaveLength(1);
  });

  it("treats a JSON value that is not an object as corrupt", () => {
    writeFileSync(file(), "null");
    const store = new WorkspaceStore(dir);
    expect(store.loadState).toBe("corrupt");
  });

  it("never exposes a half-written file: writeAtomic replaces contents in one step", () => {
    writeAtomic(file(), backup(), JSON.stringify({ n: 1 }));
    writeAtomic(file(), backup(), JSON.stringify({ n: 2 }));
    expect(readJson(file())).toEqual({ n: 2 });
    expect(readJson(backup())).toEqual({ n: 1 });
  });

  it("rotates the mobile token and persists mobile settings", () => {
    const store = new WorkspaceStore(dir);
    const first = store.mobileToken();
    expect(store.mobileToken()).toBe(first);
    const second = store.rotateMobileToken();
    expect(second).not.toBe(first);
    expect(store.mobileEnabled()).toBe(false);
    store.setMobileEnabled(true);
    store.saveMobileTls({ cert: "CERT", key: "KEY" });

    const reopened = new WorkspaceStore(dir);
    expect(reopened.mobileToken()).toBe(second);
    expect(reopened.mobileEnabled()).toBe(true);
    expect(reopened.mobileTls()).toEqual({ cert: "CERT", key: "KEY" });
  });

  it("edits a server in place and gives a re-added one its old id back", () => {
    const store = new WorkspaceStore(dir);
    const added = store.addServer({ label: "Box", url: "wss://10.0.0.5:12199/ws", token: "old", fingerprint: "aa" });
    const edited = store.updateServer(added.id, { label: "", url: "wss://10.0.0.6:12199/ws" });
    expect(edited).toMatchObject({ id: added.id, label: "wss://10.0.0.6:12199/ws", url: "wss://10.0.0.6:12199/ws" });
    expect(edited?.fingerprint).toBeUndefined();
    expect(store.serverToken(edited!)).toBe("old");
    store.updateServer(added.id, { label: "Box", url: "wss://10.0.0.6:12199/ws", token: "new" });
    expect(store.serverToken(store.servers()[0]!)).toBe("new");

    store.removeServer(added.id);
    expect(store.servers()).toEqual([]);
    expect(store.addServer({ label: "", url: "wss://10.0.0.7:12199/ws", token: "t" }).id).not.toBe(added.id);
    expect(store.addServer({ label: "", url: "wss://10.0.0.6:12199/ws", token: "t" }).id).toBe(added.id);
  });
});

describe("WorkspaceStore chat titles", () => {
  it("titles a chat from what was typed, with quoted replies kept beside it", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const typed = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.appendMessage(typed.id, { role: "user", text: "  why?\n\nreally  ", references: ["A long reply"] });
    expect(store.chat(typed.id)?.title).toBe("why? really");
    expect(store.chat(typed.id)?.transcript[0]?.references).toEqual(["A long reply"]);

    // Nothing typed, nothing attached: the quote is still a message, and names the chat.
    const quoted = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.appendMessage(quoted.id, { role: "user", text: "", references: ["The plan:\n1. build"] });
    expect(store.chat(quoted.id)?.title).toBe("The plan: 1. build");
  });
});

describe("WorkspaceStore chat sessions", () => {
  it.each([true, false])("remembers Codex Fast mode %s until a change of agent", (fastMode) => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex" });
    expect(chat.fastMode).toBeUndefined();
    store.updateChat(chat.id, { fastMode });
    store.flush();
    const reopened = new WorkspaceStore(dir);
    expect(reopened.chat(chat.id)?.fastMode).toBe(fastMode);
    expect(reopened.handoffChat(chat.id, "claude", "context")).not.toHaveProperty("fastMode");
  });

  it("keeps a chat's picked model, mode and effort across a relaunch", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.updateChat(chat.id, { model: "Claude Opus", pickedModel: "opus", mode: "accept-edits", effort: "high" });
    store.flush();
    expect(new WorkspaceStore(dir).chat(chat.id)).toMatchObject({ model: "Claude Opus", pickedModel: "opus", mode: "accept-edits", effort: "high" });
  });

  it("hands a chat to a new provider in place and keeps its context until the first prompt", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({
      projectId: project.id, connectionId: "local", provider: "claude", title: "Plans",
      transcript: [{ role: "user", text: "Make a plan" }, { role: "assistant", text: "First step" }],
      worktree: { path: "/work/branch", branch: "feature", base: "main" },
      checkpoints: [{ turnId: "first", before: "a", after: "b" }],
    });
    store.updateChat(chat.id, { mode: "read-only", pinned: true });
    const kept = structuredClone(chat);
    store.updateChat(chat.id, { nativeSessionId: "old", model: "Claude Opus", pickedModel: "opus", effort: "high" });
    expect(store.chats()[0]?.model).toBe("Claude Opus");

    expect(store.handoffChat(chat.id, "codex", "the conversation", "gpt-6")).toBe(chat);
    expect(store.chats()).toMatchObject([{ id: chat.id, provider: "codex", messageCount: 2 }]);
    expect(store.chats()[0]).not.toHaveProperty("model");
    store.flush();
    const reopened = new WorkspaceStore(dir);
    expect(reopened.chat(chat.id)).toStrictEqual({
      ...kept, provider: "codex", pickedModel: "gpt-6", forkContext: "the conversation",
    });
    reopened.clearForkContext(chat.id);
    reopened.flush();
    expect(new WorkspaceStore(dir).chat(chat.id)?.forkContext).toBeUndefined();
  });

  it("keeps the subscription and ownership when a phone switches a shared server session in place", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha", "server");
    const chat = store.createChat({ projectId: project.id, connectionId: "server", provider: "codex" });
    const host = { hostedSessionId: "shared", hostedLastSeq: 7, sharedSession: true };
    store.updateChat(chat.id, { ...host, nativeSessionId: "old", pickedModel: "old" });
    const next = store.handoffChat(chat.id, "pi", "", undefined, true);
    expect(next).toMatchObject({ ...host, provider: "pi" });
    expect(next.nativeSessionId).toBeUndefined();
    expect(next.pickedModel).toBeUndefined();
  });

  it("drops hosted session state even without a native id and replaces pending context on each handoff", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha", "server");
    const chat = store.createChat({ projectId: project.id, connectionId: "server", provider: "codex" });
    const kept = structuredClone(chat);
    store.updateChat(chat.id, {
      hostedSessionId: "hosted", hostedLastSeq: 7, sharedSession: true, pickedModel: "gpt-6", forkContext: "previous",
    });
    expect(store.handoffChat(chat.id, "claude", "new")).toStrictEqual({
      ...kept, provider: "claude", forkContext: "new",
    });
    expect(store.chats()).toHaveLength(1);
    expect(store.handoffChat(chat.id, "codex", "")).toStrictEqual(kept);
    expect(store.chats()).toHaveLength(0);
  });

  it("forgets a session the agent no longer has, carrying the conversation to the next one", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.updateChat(chat.id, { nativeSessionId: "native-1" });
    store.forgetNativeSession(chat.id, "earlier conversation");
    expect(store.chat(chat.id)?.nativeSessionId).toBeUndefined();
    expect(store.chat(chat.id)?.forkContext).toBe("earlier conversation");

    // Forgotten once: a second report (its stream ending) leaves the handoff alone.
    store.forgetNativeSession(chat.id, "something else");
    expect(store.chat(chat.id)?.forkContext).toBe("earlier conversation");
  });
});

describe("WorkspaceStore removed projects", () => {
  const newChat = (store: InstanceType<typeof WorkspaceStore>, projectId: string, fields: { startedBy?: string } = {}) => {
    const chat = store.createChat({ projectId, connectionId: "local", provider: "codex", ...fields });
    store.appendMessage(chat.id, { role: "user", text: "hello" });
    return chat.id;
  };
  const archived = (store: InstanceType<typeof WorkspaceStore>) =>
    store.chats().filter((chat) => chat.archived === true).map((chat) => chat.id).sort();

  it("archives a removed project's chats, subthreads elsewhere included, and brings exactly those back", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    const beta = store.ensureProject("/work/beta");
    store.updateProject(alpha.id, { name: "Atlas", color: "rose" });
    const [chat, earlier] = [newChat(store, alpha.id), newChat(store, alpha.id)];
    const helper = newChat(store, beta.id, { startedBy: chat });
    const other = newChat(store, beta.id);
    store.archiveChat(earlier, true);

    expect(store.removeProject(alpha.id).map((entry) => entry.id).sort()).toEqual([chat, earlier, helper].sort());
    expect(store.projects().map((project) => project.id)).toEqual([beta.id]);
    expect(store.removedProjects()).toMatchObject([{ project: { id: alpha.id, name: "Atlas", color: "rose" } }]);
    expect(store.removeProject(alpha.id)).toEqual([]);
    store.flush();

    // However often Klein starts again, nothing is deleted.
    new WorkspaceStore(dir).flush();
    const later = new WorkspaceStore(dir);
    expect(archived(later)).toEqual([chat, earlier, helper].sort());
    expect(later.chat(chat)?.transcript.map((message) => message.text)).toEqual(["hello"]);
    expect(later.chatProject(later.chat(chat)!)).toMatchObject({ id: alpha.id, name: "Atlas" });

    expect(later.restoreProject(alpha.id)).toMatchObject({ id: alpha.id, name: "Atlas", color: "rose" });
    expect(archived(later)).toEqual([earlier]);
    expect(later.projects().map((project) => project.id).sort()).toEqual([alpha.id, beta.id].sort());
    expect(later.removedProjects()).toEqual([]);
    expect(later.chat(other)).toBeDefined();
  });

  it("tells the chats a removal archived from one archived in the same moment", () => {
    vi.useFakeTimers({ now: 1_000 });
    try {
      const store = new WorkspaceStore(dir);
      const alpha = store.ensureProject("/work/alpha");
      const [chat, earlier] = [newChat(store, alpha.id), newChat(store, alpha.id)];
      store.archiveChat(earlier, true);
      store.removeProject(alpha.id);
      store.restoreProject(alpha.id);
      expect(archived(store)).toEqual([earlier]);
      expect(store.chat(chat)?.archived).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists the project again once one of its chats is restored or its folder is opened", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    store.updateProject(alpha.id, { name: "Atlas", color: "rose" });
    const [one, two] = [newChat(store, alpha.id), newChat(store, alpha.id)];
    store.removeProject(alpha.id);
    store.archiveChat(one, false);
    expect(store.projects()).toMatchObject([{ id: alpha.id, name: "Atlas", color: "rose" }]);
    expect(archived(store)).toEqual([two]);

    store.removeProject(alpha.id);
    expect(store.ensureProject("/work/alpha").id).toBe(alpha.id);
    expect(store.projects()).toMatchObject([{ id: alpha.id, name: "Atlas" }]);
    expect(store.projects()[0]).not.toHaveProperty("removedAt");
    // Its chats wait in Archived chats: only the folder was asked for.
    expect(archived(store)).toEqual([one, two].sort());

    store.removeProject(alpha.id);
    newChat(store, alpha.id);
    expect(store.projects().map((project) => project.id)).toEqual([alpha.id]);
  });

  it("lists a removed project whose chat an older Klein went on with", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    newChat(store, alpha.id);
    store.flush();
    const saved = readJson(file());
    saved.projects[0].removedAt = 5;
    writeFileSync(file(), JSON.stringify(saved));
    expect(new WorkspaceStore(dir).projects().map((project) => project.id)).toEqual([alpha.id]);
  });

  it("keeps the last writes of a turn that settles after its project was removed", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    const chat = newChat(store, alpha.id);
    store.removeProject(alpha.id);
    store.appendMessage(chat, { role: "assistant", text: "done" });
    store.updateChat(chat, { nativeSessionId: "native-1", model: "o4" });
    store.addCheckpoint(chat, { turnId: "t1", before: "a", after: "b" });
    expect(store.projects()).toEqual([]);
    expect(archived(store)).toEqual([chat]);

    store.restoreProject(alpha.id);
    const back = store.chat(chat);
    expect(back?.transcript.map((message) => message.text)).toEqual(["hello", "done"]);
    expect(back).toMatchObject({ nativeSessionId: "native-1", model: "o4" });
    expect(back?.checkpoints?.map((entry) => entry.turnId)).toEqual(["t1"]);
  });
});

describe("WorkspaceStore empty chats", () => {
  it("leaves chats nothing was said in out of the list, and prunes them with their tabs' links", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const empty = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex" });
    const used = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex" });
    store.appendMessage(used.id, { role: "user", text: "hello" });
    const fork = store.createChat({
      projectId: project.id,
      connectionId: "local",
      provider: "codex",
      forkContext: "earlier conversation",
    });
    store.saveLayout({
      tabs: [
        { id: "tab-1", projectId: project.id, connectionId: "local", chatId: empty.id, provider: "codex" },
        { id: "tab-2", projectId: project.id, connectionId: "local", chatId: used.id, provider: "codex" },
      ],
    });

    expect(store.chats().map((chat) => chat.id).sort()).toEqual([used.id, fork.id].sort());
    // Asked for by id it is still there, for whatever has it open.
    expect(store.summary(empty.id)?.title).toBe("New chat");

    expect(store.pruneEmptyChats().map((chat) => chat.id)).toEqual([empty.id]);
    expect(store.chat(empty.id)).toBeUndefined();
    // Its tab comes back as a new-chat page for the same agent.
    expect(store.layout().tabs).toEqual([
      { id: "tab-1", projectId: project.id, connectionId: "local", provider: "codex" },
      { id: "tab-2", projectId: project.id, connectionId: "local", chatId: used.id, provider: "codex" },
    ]);
    expect(store.pruneEmptyChats()).toEqual([]);
  });

  it("archives a chat: still listed with its flag and the time, its tab kept for an agent at work, until it is brought back", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex" });
    store.appendMessage(chat.id, { role: "user", text: "hello" });
    store.saveLayout({ tabs: [{ id: "tab-1", projectId: project.id, connectionId: "local", chatId: chat.id, provider: "codex" }] });

    store.archiveChat(chat.id, true);
    expect(store.chats()).toMatchObject([{ id: chat.id, archived: true, archivedAt: expect.any(Number) }]);
    expect(store.layout().tabs).toHaveLength(1);
    store.flush();
    expect(new WorkspaceStore(dir).chat(chat.id)?.archived).toBe(true);

    store.archiveChat(chat.id, false);
    expect(store.chats()[0]).not.toHaveProperty("archived");
    expect(store.chats()[0]).not.toHaveProperty("archivedAt");
    expect(store.chat(chat.id)?.transcript).toHaveLength(1);
  });

  it("keeps an empty chat that has a worktree: nothing else knows where it is", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const worktree = { path: "/wt/alpha-1", branch: "klein/1", base: "main" };
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex", worktree });
    expect(store.pruneEmptyChats()).toEqual([]);
    expect(store.chat(chat.id)?.worktree).toEqual(worktree);
    expect(store.chats()).toEqual([]);
  });

  it("knows a worktree is still in use while a fork of its chat works there", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const worktree = { path: "/wt/alpha-1", branch: "klein/1", base: "main" };
    const source = store.createChat({ projectId: project.id, connectionId: "local", provider: "codex", worktree });
    store.createChat({ projectId: project.id, connectionId: "local", provider: "codex", worktree });
    store.deleteChat(source.id);
    expect(store.worktreeInUse(worktree.path)).toBe(true);
    expect(store.worktreeInUse("/wt/other")).toBe(false);
  });
});

describe("WorkspaceStore write failures", () => {
  it("reports a failing save once, and again when saving works", () => {
    const store = new WorkspaceStore(dir);
    const reports: (string | undefined)[] = [];
    store.onWriteError = (message) => reports.push(message);
    store.ensureProject("/work/alpha");
    store.flush();
    expect(reports).toEqual([]);

    // A directory where the file goes can't be rotated or replaced.
    rmSync(file());
    mkdirSync(file());
    store.ensureProject("/work/beta");
    store.flush();
    store.flush();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toEqual(expect.any(String));
    expect(reports[0]).not.toContain(".tmp");
    expect(store.writeError).toBe(reports[0]);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    rmSync(file(), { recursive: true });
    store.flush();
    expect(reports).toEqual([reports[0], undefined]);
    expect(store.writeError).toBeUndefined();
    expect(readJson(file()).projects).toHaveLength(2);
  });

  // Each attempt's error names its own temp file; it is still the one failure.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports a read-only folder once, without the temp file's name",
    () => {
      const store = new WorkspaceStore(dir);
      const reports: (string | undefined)[] = [];
      store.onWriteError = (message) => reports.push(message);
      chmodSync(dir, 0o555);
      try {
        store.ensureProject("/work/alpha");
        store.flush();
        store.ensureProject("/work/beta");
        store.flush();
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(reports).toEqual([`its folder can't be written to (${dir})`]);
    },
  );
});

describe("WorkspaceStore saves", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for a burst of saves to settle, but not forever", async () => {
    vi.useFakeTimers();
    const store = new WorkspaceStore(dir);
    const written = () => {
      try {
        return readJson(file()).projects.length as number;
      } catch {
        return 0;
      }
    };

    store.ensureProject("/work/alpha");
    vi.advanceTimersByTime(200);
    store.ensureProject("/work/beta");
    vi.advanceTimersByTime(200);
    await store.settled();
    expect(written()).toBe(0);
    vi.advanceTimersByTime(100);
    await store.settled();
    expect(written()).toBe(2);

    // A save every 100ms never goes quiet; it still lands within a second.
    for (let index = 0; index < 9; index += 1) {
      store.ensureProject(`/work/stream-${index}`);
      vi.advanceTimersByTime(100);
    }
    await store.settled();
    expect(written()).toBe(2);
    store.ensureProject("/work/last");
    vi.advanceTimersByTime(100);
    await store.settled();
    expect(written()).toBe(12);
  });
});

describe("WorkspaceStore checkpoints", () => {
  it("hands back the records it trims, so their snapshots can be let go", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    for (let i = 0; i < 200; i += 1) {
      expect(store.addCheckpoint(chat.id, { turnId: `t${i}`, before: `b${i}`, after: `a${i}` })).toEqual([]);
    }
    expect(store.addCheckpoint(chat.id, { turnId: "t200", before: "b200", after: "a200" })).toEqual([
      { turnId: "t0", before: "b0", after: "a0" },
    ]);
    expect(store.chat(chat.id)?.checkpoints).toHaveLength(200);
  });

  it("remembers the last restore until it is cleared", () => {
    const store = new WorkspaceStore(dir);
    const project = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: project.id, connectionId: "local", provider: "claude" });
    store.setLastRestore(chat.id, { snapshot: "tree", paths: ["a.txt"] });
    store.flush();
    expect(new WorkspaceStore(dir).chat(chat.id)?.lastRestore).toEqual({ snapshot: "tree", paths: ["a.txt"] });
    store.setLastRestore(chat.id, undefined);
    expect(store.chat(chat.id)?.lastRestore).toBeUndefined();
  });
});

describe("WorkspaceStore secrets", () => {
  /** A workspace written while no keyring was available: everything in plaintext. */
  function plaintextWorkspace(): void {
    const store = new WorkspaceStore(dir);
    store.addServer({ label: "box", url: "ws://box:1", token: "server-secret" });
    store.mobileToken();
    store.saveMobileTls({ cert: "CERT", key: "tls-secret" });
    store.flush();
  }

  it("encrypts plaintext secrets once a keyring is available, in the backup too", () => {
    plaintextWorkspace();
    const token = new WorkspaceStore(dir).mobileToken();
    keyring.available = true;

    const store = new WorkspaceStore(dir);
    for (const path of [file(), backup()]) {
      const text = readFileSync(path, "utf8");
      expect(text).not.toContain("server-secret");
      expect(text).not.toContain("tls-secret");
      expect(text).not.toContain(token);
    }
    expect(store.serverToken(store.servers()[0]!)).toBe("server-secret");
    expect(store.mobileToken()).toBe(token);
    expect(store.mobileTls()).toEqual({ cert: "CERT", key: "tls-secret" });
  });

  it("doesn't ask for the keyring at startup when no secret needs moving into it", () => {
    seeded();
    keyring.asked = 0;
    new WorkspaceStore(dir);
    expect(keyring.asked).toBe(0);
  });

  it("keeps the phone pairing while the keyring is unavailable instead of minting over it", () => {
    keyring.available = true;
    plaintextWorkspace();
    const token = new WorkspaceStore(dir).mobileToken();
    keyring.available = false;

    const locked = new WorkspaceStore(dir);
    expect(() => locked.mobileToken()).toThrow(/keyring/);
    expect(() => locked.mobileTls()).toThrow(/keyring/);
    expect(locked.serverToken(locked.servers()[0]!)).toBeNull();

    keyring.available = true;
    const unlocked = new WorkspaceStore(dir);
    expect(unlocked.mobileToken()).toBe(token);
    expect(unlocked.mobileTls()).toEqual({ cert: "CERT", key: "tls-secret" });
  });

  it("starts the pairing over when the keyring can no longer decrypt it", () => {
    keyring.available = true;
    plaintextWorkspace();
    const token = new WorkspaceStore(dir).mobileToken();
    keyring.lost = true;

    const store = new WorkspaceStore(dir);
    expect(store.mobileTls()).toBeUndefined();
    expect(store.mobileToken()).not.toBe(token);
    expect(store.serverToken(store.servers()[0]!)).toBeNull();
  });
});

describe("WorkspaceStore pinning", () => {
  it("keeps the branch a project-folder chat last worked on, across restarts", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    const chat = store.createChat({ projectId: alpha.id, connectionId: "local", provider: "claude", title: "Feature" });
    store.appendMessage(chat.id, { role: "user", text: "hello" });
    expect(store.chats()[0]?.branch).toBeUndefined();

    store.updateChat(chat.id, { branch: "feature" });
    expect(store.chats()[0]?.branch).toBe("feature");

    store.flush();
    expect(new WorkspaceStore(dir).chats()[0]?.branch).toBe("feature");
  });

  it("sorts pinned projects and chats ahead of newer unpinned ones and persists across restarts", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    const beta = store.ensureProject("/work/beta");
    store.touchProject(beta.id);
    store.pinProject(alpha.id, true);

    expect(store.projects().map((project) => [project.id, project.pinned])).toEqual([
      [alpha.id, true],
      [beta.id, undefined],
    ]);

    const firstChat = store.createChat({ projectId: alpha.id, connectionId: "local", provider: "claude", title: "First" });
    const secondChat = store.createChat({ projectId: alpha.id, connectionId: "local", provider: "claude", title: "Second" });
    store.appendMessage(firstChat.id, { role: "user", text: "hello" });
    store.appendMessage(secondChat.id, { role: "user", text: "world" });
    store.pinChat(firstChat.id, true);

    expect(store.chats().map((chat) => [chat.id, chat.pinned])).toEqual([
      [firstChat.id, true],
      [secondChat.id, undefined],
    ]);

    store.flush();
    const reopened = new WorkspaceStore(dir);
    expect(reopened.projects().map((project) => [project.id, project.pinned])).toEqual([
      [alpha.id, true],
      [beta.id, undefined],
    ]);
    expect(reopened.chats().map((chat) => [chat.id, chat.pinned])).toEqual([
      [firstChat.id, true],
      [secondChat.id, undefined],
    ]);

    reopened.pinProject(alpha.id, false);
    reopened.pinChat(firstChat.id, false);
    expect(reopened.projects()[0]?.pinned).toBeUndefined();
    expect(reopened.chats().find((chat) => chat.id === firstChat.id)?.pinned).toBeUndefined();
  });

  it("persists sidebar project order across restarts, a removed project's place too", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    const beta = store.ensureProject("/work/beta");
    const gamma = store.ensureProject("/work/gamma");
    store.saveLayout({ tabs: [], projectOrder: [gamma.id, alpha.id, beta.id] });
    store.flush();

    const reopened = new WorkspaceStore(dir);
    expect(reopened.layout().projectOrder).toEqual([gamma.id, alpha.id, beta.id]);

    reopened.removeProject(alpha.id);
    reopened.flush();
    expect(new WorkspaceStore(dir).layout().projectOrder).toEqual([gamma.id, alpha.id, beta.id]);
  });
});

describe("WorkspaceStore moving project-less chats", () => {
  it("moves a project-less chat into a local project, resets session state, and persists", () => {
    const store = new WorkspaceStore(dir);
    const alpha = store.ensureProject("/work/alpha");
    const chat = store.createChat({
      projectId: NO_PROJECT,
      scratchId: "scratch-1",
      connectionId: "local",
      provider: "claude",
      title: "Quick thought",
    });
    store.appendMessage(chat.id, { role: "user", text: "Help me sketch this" });
    store.updateChat(chat.id, {
      nativeSessionId: "native-1",
      hostedSessionId: "hosted-1",
      hostedLastSeq: 4,
      branch: "main",
    });
    store.addCheckpoint(chat.id, { turnId: "t1", before: "abc" });
    store.setLastRestore(chat.id, { snapshot: "abc", paths: ["a.txt"] });
    store.pinChat(chat.id, true);
    store.saveLayout({
      tabs: [{ id: "tab-1", projectId: NO_PROJECT, connectionId: "local", chatId: chat.id }],
    });

    const moved = store.moveChatToProject(chat.id, alpha.id, { forkContext: "prior context" });
    expect(moved.projectId).toBe(alpha.id);
    expect(moved.scratchId).toBeUndefined();
    expect(moved.nativeSessionId).toBeUndefined();
    expect(moved.hostedSessionId).toBeUndefined();
    expect(moved.hostedLastSeq).toBeUndefined();
    expect(moved.checkpoints).toBeUndefined();
    expect(moved.lastRestore).toBeUndefined();
    expect(moved.branch).toBeUndefined();
    expect(moved.forkContext).toBe("prior context");
    expect(moved.pinned).toBe(true);
    expect(store.scratchInUse("scratch-1")).toBe(false);
    expect(store.layout().tabs[0]?.projectId).toBe(alpha.id);
    expect(store.chats().find((entry) => entry.id === chat.id)?.projectId).toBe(alpha.id);

    store.flush();
    const reopened = new WorkspaceStore(dir);
    expect(reopened.chat(chat.id)?.projectId).toBe(alpha.id);
    expect(reopened.chat(chat.id)?.forkContext).toBe("prior context");
    expect(reopened.chat(chat.id)?.nativeSessionId).toBeUndefined();
    expect(reopened.layout().tabs[0]?.projectId).toBe(alpha.id);
  });

  it("promotes a subthread when moved independently and rejects invalid targets", () => {
    const store = new WorkspaceStore(dir);
    const local = store.ensureProject("/work/local");
    const remote = store.ensureProject("/srv/remote", "server-1");
    const parent = store.createChat({ projectId: NO_PROJECT, connectionId: "local", provider: "claude", title: "Parent" });
    const child = store.createChat({
      projectId: NO_PROJECT,
      connectionId: "local",
      provider: "claude",
      title: "Child",
      startedBy: parent.id,
    });

    expect(() => store.moveChatToProject(child.id, remote.id)).toThrow(/local project/);
    expect(() => store.moveChatToProject(child.id, "missing")).toThrow(/no longer exists/);

    const moved = store.moveChatToProject(child.id, local.id, { promote: true });
    expect(moved.projectId).toBe(local.id);
    expect(moved.startedBy).toBeUndefined();
    expect(moved.spawnedFrom).toBe(parent.id);

    expect(() => store.moveChatToProject(child.id, local.id)).toThrow(/without a project/);
  });
});


describe("workspace recovery boundaries", () => {
  it.each([{}, { version: 2, chats: [null] }, { projects: {} }, { layout: { tabs: [null] } }, { removedProjects: [{}] }, { servers: [null] }])(
    "recovers from a structurally damaged workspace %j", (invalid) => {
      seeded();
      const value = Object.keys(invalid).length ? { ...readJson(file()), ...invalid } : invalid;
      writeFileSync(file(), JSON.stringify(value));
      const store = new WorkspaceStore(dir);
      expect(store.loadState).toBe("recovered");
      expect(readJson(store.corruptPath!)).toEqual(value);
      expect(store.projects()).toHaveLength(1);
      store.flush();
      expect(readJson(backup()).projects).toHaveLength(1);
    },
  );

  it("leaves a newer workspace and its older backup in place across an attempted downgrade", () => {
    seeded();
    const future = { ...readJson(file()), version: 4 };
    const prior = readJson(backup());
    writeFileSync(file(), JSON.stringify(future));
    const store = new WorkspaceStore(dir);
    expect(store.writable).toBe(false);
    expect(store.writeError).toContain("newer");
    store.ensureProject("/another");
    store.flush();
    expect(readJson(file())).toEqual(future);
    expect(readJson(backup())).toEqual(prior);
  });

  it("leaves an inaccessible path alone", () => {
    mkdirSync(file());
    const store = new WorkspaceStore(dir);
    expect(store.writable).toBe(false);
    store.flush();
    expect(readdirSync(file())).toEqual([]);
  });

  it("migrates a legacy history once, preserving the original and grouping related chats", () => {
    const legacy = join(dir, "sessions.json");
    const entries = ["1", "2"].map(id => ({
      id, provider: "codex", cwd: "/work", title: "Legacy", createdAt: 1, updatedAt: 2,
      transcript: [{ role: "assistant", text: "hello" }],
    }));
    writeFileSync(legacy, JSON.stringify(entries));
    new WorkspaceStore(dir).flush();
    const reopened = new WorkspaceStore(dir);
    expect(reopened.loadState).toBe("loaded");
    expect(reopened.projects()).toHaveLength(1);
    expect(reopened.chats()).toHaveLength(2);
    expect(readJson(legacy)).toEqual(entries);
  });

  it("quarantines invalid legacy history before saving a new workspace", () => {
    writeFileSync(join(dir, "sessions.json"), "[null]");
    const store = new WorkspaceStore(dir);
    expect(store.loadState).toBe("corrupt");
    store.flush();
    expect(readJson(store.corruptPath!)).toEqual([null]);
  });

  it("doesn't replace either file when an in-flight save is superseded just before commit", async () => {
    const { writeAtomicAsync } = await import("../src/main/store.js");
    seeded();
    const primary = readJson(file());
    const prior = readJson(backup());
    let checks = 0;
    await writeAtomicAsync(file(), backup(), "stale", () => ++checks === 1);
    expect(checks).toBe(2);
    expect(readJson(file())).toEqual(primary);
    expect(readJson(backup())).toEqual(prior);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
