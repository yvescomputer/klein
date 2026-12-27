// What each permission is worth. Klein offers "Just looking" and "Ask first" only
// where the agent is held to them, so the kit's side of that is checked here too:
// an update that loosens it fails this file before it reaches anyone.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PermissionMode, ProviderAdapter } from "@klein-kit/core";
import { describe, expect, it, vi } from "vitest";
import { holdingClaude } from "../src/main/claude-modes.js";
import {
  defaultChatMode, MODE_OPTIONS, modeDetail, modeHint, modeHolds, modeLabel, modeNote, modeOptions, parseChatMode, WORKING_MODE_OPTIONS,
} from "../src/shared/chat-modes.js";
import { allowedMode, allowsMore, isPermissionMode, PERMISSION_MODES } from "../src/shared/ipc.js";
import { THREAD_MODES } from "../src/threads-mcp/tools.js";
import { coldTab, draftTab, toPersisted } from "../src/renderer/state.js";
import { deriveTabsSnapshot } from "../src/renderer/tabs-derived.js";

const providers = join(dirname(fileURLToPath(import.meta.resolve("@klein-kit/core"))), "providers");
const kit = (file: string) => import(pathToFileURL(join(providers, file)).href);
const values = (options: readonly { value: PermissionMode }[]) => options.map((option) => option.value);

describe("a chat that hasn't started", () => {
  const draft = draftTab("p", "local");

  it("keeps the permission picked for it across a restart", () => {
    const [saved] = toPersisted([{ ...draft, draftMode: "read-only" }]);
    expect(coldTab(saved!, undefined).draftMode).toBe("read-only");
    // Without a pick it goes on following the default, and a damaged one is no pick.
    expect(toPersisted([draft])[0]).not.toHaveProperty("mode");
    expect(coldTab({ ...saved!, mode: "everything" as PermissionMode }, undefined)).not.toHaveProperty("draftMode");
    // Once it runs, the chat's own record says.
    expect(toPersisted([{ ...draft, status: "live", draftMode: "read-only" }])[0]).not.toHaveProperty("mode");
  });

  it("saves the layout when another is picked", () => {
    const before = deriveTabsSnapshot(undefined, [draft]);
    expect(deriveTabsSnapshot(before, [{ ...draft, draftMode: "ask" }]).persistedVersion).not.toBe(before.persistedVersion);
  });
});

describe("permission choices", () => {
  it("covers every mode, least access first", () => {
    expect(values(MODE_OPTIONS)).toEqual(PERMISSION_MODES);
    expect(MODE_OPTIONS.map((option) => option.label)).toEqual(["Just looking", "Ask first", "Auto", "Full access"]);
  });

  it("offers what the machine allows and the agent is held to", () => {
    for (const provider of ["claude", "codex", "opencode", "pi", "antigravity"] as const) {
      expect(values(modeOptions(undefined, provider))).toEqual(PERMISSION_MODES);
    }
    expect(values(modeOptions(undefined, "cursor"))).toEqual(["accept-edits", "full-auto"]);
    expect(values(modeOptions(undefined, "claude", true))).toEqual(["ask", "accept-edits", "full-auto"]);
    expect(values(modeOptions(["read-only", "ask"], "codex", true))).toEqual(["read-only", "ask"]);
    expect(modeOptions(["read-only", "ask"], "cursor")).toEqual([]);
  });

  it("names a policy the agent isn't held to as Restricted", () => {
    expect(modeLabel("read-only", "claude")).toBe("Just looking");
    expect(modeLabel("read-only", "claude", true)).toBe("Restricted");
    expect(modeLabel("ask", "cursor")).toBe("Restricted");
    expect(modeDetail("ask", "cursor")).not.toContain("Asks");
    expect(modeHint("accept-edits", "cursor")).toBe("Edits, skips risky commands");
    expect(modeNote(undefined, "codex")).toBeUndefined();
    expect(modeNote(["accept-edits"], "codex")).toContain("limits");
  });

  it("keeps a saved default, whatever it is, and falls back to Auto", () => {
    for (const mode of PERMISSION_MODES) expect(defaultChatMode(mode)).toBe(mode);
    for (const mode of [undefined, null, "", "plan", 3]) expect(defaultChatMode(mode)).toBe("accept-edits");
  });

  it("reads the names and the older wire names", () => {
    expect(["just looking", "Ask-First", "auto", "full access"].map(parseChatMode)).toEqual(PERMISSION_MODES);
    expect(PERMISSION_MODES.map(parseChatMode)).toEqual(PERMISSION_MODES);
    expect(parseChatMode("everything")).toBeUndefined();
  });

  it("leaves agents' threads and server keys at Auto and Full access", () => {
    expect(values(WORKING_MODE_OPTIONS)).toEqual(["accept-edits", "full-auto"]);
    expect(THREAD_MODES).toEqual(["accept-edits", "full-auto"]);
  });

  it("tells when a machine's limits would mean more access than was picked", () => {
    const raised = (allowed: PermissionMode[] | undefined, wanted: PermissionMode) => allowsMore(allowedMode(allowed, wanted), wanted);
    expect(raised(["accept-edits", "full-auto"], "read-only")).toBe(true);
    expect(raised(["accept-edits"], "ask")).toBe(true);
    expect(raised(["full-auto"], "accept-edits")).toBe(true);
    expect(raised(["read-only", "ask"], "full-auto")).toBe(false);
    expect(raised(["ask"], "ask")).toBe(false);
    expect(raised(undefined, "read-only")).toBe(false);
  });
});

describe("what agents are held to", () => {
  it("Codex: a read-only sandbox, or asking for anything not known to be safe", async () => {
    // Its policy isn't exported, so its source is what there is to read.
    const source = readFileSync(join(providers, "codex/session.js"), "utf8");
    const policy = source.slice(source.indexOf("function nativePolicy("));
    expect(policy).toMatch(/mode === "read-only"[\s\S]{0,600}sandbox: "read-only"/);
    expect(policy).toMatch(/mode === "ask" \? "untrusted" : "on-request"/);
  });

  it("OpenCode: always asks Klein, which refuses while only looking", async () => {
    const { arbitrateOpencodePermission: answer, OPENCODE_ALWAYS_ASK_PERMISSION: asks } = await kit("opencode/protocol.js");
    expect(asks).toMatchObject({ bash: "ask", edit: "ask" });
    for (const kind of ["shell", "file_edit"]) {
      expect(answer("read-only", kind)).toBe("deny");
      expect(answer("ask", kind)).toBeUndefined();
    }
  });

  it("Pi: Klein's gate blocks or asks", async () => {
    const gate = (await kit("pi/permission-gate.js")).default;
    const run = async (mode: PermissionMode, toolName: string) => {
      vi.stubEnv("KLEIN_KIT_PI_PERMISSION_MODE", mode);
      const on = new Map<string, (event: unknown, context: unknown) => Promise<{ block?: boolean } | undefined>>();
      gate({ registerCommand() {}, on: (name: string, handler: never) => on.set(name, handler) });
      const select = vi.fn(async () => "Deny");
      const result = await on.get("tool_call")!({ toolName, input: {} }, { hasUI: true, ui: { select } });
      vi.unstubAllEnvs();
      return { blocked: result?.block === true, asked: select.mock.calls.length > 0 };
    };
    for (const tool of ["bash", "edit", "write"]) {
      expect(await run("read-only", tool)).toEqual({ blocked: true, asked: false });
      expect(await run("ask", tool)).toEqual({ blocked: true, asked: true });
    }
    expect(await run("read-only", "read")).toEqual({ blocked: false, asked: false });
  });

  it("Antigravity: plan mode and its default, which ask Klein", async () => {
    const { agyMode } = await kit("antigravity/protocol.js");
    expect(agyMode("read-only", [])).toBe("plan");
    expect(agyMode("ask", [])).toBe("default");
  });

  it("Cursor can't ask, so neither is offered", async () => {
    const { cursorCapabilities, buildCursorArgs } = await kit("cursor.js");
    expect(cursorCapabilities.permissionCallback).toBe("none");
    expect(modeHolds("read-only", "cursor") || modeHolds("ask", "cursor")).toBe(false);
    // Still passed on as the nearest it has, never as more.
    for (const permissionMode of ["read-only", "ask"]) {
      expect(buildCursorArgs({ cwd: "/work", prompt: "hi", permissionMode })).not.toContain("--force");
    }
  });
});

describe("holding Claude Code to its mode", () => {
  /** A session that notes what it is told, in order. */
  const setup = (refuse = false) => {
    const told: string[] = [];
    const close = vi.fn(async () => undefined);
    const adapter = {
      id: "claude",
      createSession: async (options: { permissionMode?: PermissionMode }) => ({
        permissionMode: options.permissionMode,
        raw: () => ({
          sendControlRequest: async (request: { subtype: string; settings: unknown }) => {
            if (refuse) throw new Error("unknown request");
            told.push(`${request.subtype} ${JSON.stringify(request.settings)}`);
          },
        }),
        async setPermissionMode(mode: PermissionMode) {
          told.push(mode);
          this.permissionMode = mode;
        },
        close,
      }),
    } as unknown as ProviderAdapter;
    return { adapter: holdingClaude(adapter), told, close };
  };
  const HELD = 'apply_flag_settings {"useAutoModeDuringPlan":false}';

  it("turns off its own approvals before a chat that looks or asks begins", async () => {
    for (const permissionMode of ["read-only", "ask"] as const) {
      const { adapter, told } = setup();
      await adapter.createSession({ permissionMode });
      expect(told).toEqual([HELD]);
    }
  });

  it("does so when a running chat is switched, and enters by way of Ask first", async () => {
    const { adapter, told } = setup();
    const session = await adapter.createSession({ permissionMode: "full-auto" });
    expect(told).toEqual([]);
    await session.setPermissionMode("read-only");
    // An approved plan goes back to the mode before it: never to Full access.
    expect(told).toEqual([HELD, "ask", "read-only"]);
    await session.setPermissionMode("ask");
    await session.setPermissionMode("read-only");
    expect(told.slice(3)).toEqual(["ask", "read-only"]);
  });

  it("starts nothing, and switches nothing, when it can't", async () => {
    const { adapter, told, close } = setup(true);
    await expect(adapter.createSession({ permissionMode: "read-only" })).rejects.toThrow("couldn’t be limited");
    expect(close).toHaveBeenCalledOnce();
    const session = await adapter.createSession({ permissionMode: "accept-edits" });
    await expect(session.setPermissionMode("read-only")).rejects.toThrow("unknown request");
    expect(told).toEqual([]);
  });

  it("leaves Auto, Full access and helpers without tools as they were", async () => {
    const { adapter, told } = setup();
    const session = await adapter.createSession({ permissionMode: "accept-edits" });
    await session.setPermissionMode("full-auto");
    await adapter.createSession({ permissionMode: "read-only", providerOptions: { textOnly: true } });
    expect(told).toEqual(["full-auto"]);
    expect(isPermissionMode("read-only")).toBe(true);
  });
});
