import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "../src/shared/ipc.js";
import {
  compileLiveCss,
  interpolateAction,
  interpolateTemplate,
  LIVE_UI_STARTERS,
  sanitizeCustomCss,
  sanitizeTokens,
  uiContentHash,
  UI_MAX_COMMAND_CHARS,
  UI_MAX_CONFIRM_DETAIL,
  UI_MAX_CONFIRM_MESSAGE,
  UI_MAX_HISTORY,
  UI_MAX_URL_CHARS,
  UI_SCHEME,
  validateAction,
  validateSurface,
  type LiveUiState,
} from "../src/shared/live-ui.js";
import { BUILTIN_THEMES, type ThemeInfo } from "../src/shared/themes.js";
import { executeVerifiedRun, LiveUiHost, resolveUiUrl, verifyExpectedRunDir, writeCustomThemeFile } from "../src/main/live-ui.js";
import { miseEnv } from "../src/main/environment.js";
import { confirmLiveUiAction } from "../src/main/live-ui-ipc.js";
import { ThemeLibrary } from "../src/main/themes.js";
import * as tools from "../src/main/tools.js";
import { UI_FRAME_CSP, uiDocument } from "../src/main/ui-frame.js";

// Directory chmod doesn't prevent writes on Windows or under a privileged
// test user. Reject only the host's staged state write and keep all reads,
// watchers, backup handling and subsequent writes on the real filesystem.
const blockedWrite = vi.hoisted(() => ({ prefix: "", attempts: 0 }));
vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const fs = await importOriginal();
  return {
    ...fs,
    async writeFile(...args: Parameters<typeof fs.writeFile>) {
      const [path] = args;
      if (blockedWrite.prefix && typeof path === "string" && path.startsWith(blockedWrite.prefix)) {
        blockedWrite.attempts++;
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      }
      return fs.writeFile(...args);
    },
  };
});

describe("Live UI CSS and token sanitization", () => {
  it("accepts valid CSS custom property tokens and rejects dangerous values and escapes", () => {
    expect(sanitizeTokens({ "--column": "880px", "--accent": "#ff6b6b" })).toEqual({
      "--column": "880px",
      "--accent": "#ff6b6b",
    });
    expect(() => sanitizeTokens({ color: "red" })).toThrow(/Invalid CSS custom property/);
    expect(() => sanitizeTokens({ "--x": "red; body { display: none }" })).toThrow(/disallowed CSS/);
    expect(() => sanitizeTokens({ "--bg": "url(https://evil.example/a.png)" })).toThrow(/disallowed CSS/);
    expect(() => sanitizeTokens({ "--bg": "\\75 rl(https://evil.example/a.png)" })).toThrow(/disallowed CSS/);
    expect(() => sanitizeTokens({ "--bg": 'image-set("https://evil.example/a.png" 1x)' })).toThrow(/disallowed CSS/);
  });

  it("strips @import, external url(), escaped CSS functions, image-set() strings, and closing style tags", {
    // A descheduled Windows worker can miss this wall-clock limit. Only
    // retry the timing assertion. Correctness failures remain immediate.
    retry: { count: process.platform === "win32" ? 2 : 0, condition: /Wall-clock limit/ },
  }, () => {
    const dirty = [
      `@import url("https://evil.example/a.css");`,
      `\\@\\69 mport "https://evil.example/b.css";`,
      `.b { background: \\75 rl("https://evil.example/esc.png"); }`,
      `.c { background: image-set("https://evil.example/set.png" 1x); }`,
      `.c2 { background: image-set(url("data:image/png;base64,AA==") 1x, "https://evil.example/nested.png" 2x); }`,
      `.c3 { background: image-set(type("image/png") "https://evil.example/typed.png" 1x); }`,
      `.c4 { background: image-set(var(--sneaky-url) 1x); }`,
      `.d { background: image("https://evil.example/img.png"); }`,
      `.d2 { background: cross-fade(50% var(--sneaky-url), 50% red); }`,
      `.e { content: "unterminated\n} .e2 { background: url("https://evil.example/after-nl.png"); }`,
      `.f { content: 'unterminated\r\n} .f2 { background: image-set("https://evil.example/after-crlf.png" 1x); }`,
      `.g { background: url("\\68 ttps://evil.example/esc-in-str.png"); }`,
      `.h { content: "hello \\"world\\" /* keep */"; }`,
      `.i { content: "hex\\000020\n/* still-inside-string */end"; }`,
      `\\/\\* escaped-comment \\*\\/ .j { opacity: 0.9; }`,
      `.k { background: \\\\\\\\\\\\\\\\75 rl("https://evil.example/deep-esc.png"); }`,
      `.ok { background: url("data:image/svg+xml;utf8,<svg/>"); clip-path: url(#my-clip); }`,
      `.ok2 { background: image-set(url("data:image/png;base64,AA==") 1x, type("image/png")); }`,
      `.x { width: expression(alert(1)); behavior: url(x.htc); }`,
      `</style><script>alert(1)</script>`,
    ].join("\n");
    const clean = sanitizeCustomCss(dirty);
    expect(clean).not.toContain("evil.example");
    expect(clean).not.toContain("--sneaky-url");
    expect(clean).toContain(`content: "hello \\"world\\" /* keep */"`);
    expect(clean).toContain(`/* still-inside-string */`);
    expect(clean).toContain("data:image/svg+xml;utf8");
    expect(clean).toContain("url(#my-clip)");
    expect(clean).not.toMatch(/expression\s*\(/i);
    expect(clean).not.toMatch(/behavior\s*:/i);
    expect(clean).not.toContain("</style>");
    // Sanitization must be strictly idempotent so watcher reloads of saved CSS never mutate it or broadcast spuriously.
    expect(sanitizeCustomCss(clean)).toBe(clean);

    // Adversarial 120+ KB inputs (nested escapes, unmatched decoded `/*`, 2,400 nested `image-set()`,
    // repeated `</style` prefixes, repeated `@import {`, comment-joining `/\/\*x\*\2f *` and `/@import "x";*`,
    // and `@import` inside quoted strings) must all run in strict O(N) linear time (< 150ms) and be 100% idempotent.
    const commentJoinInput = `/\\/\\*x\\*\\2f * .survive { color: red; }`;
    const importJoinInput = `/@import "x";* .survive2 { color: green; }`;
    const importInString = `.quoted { content: "@import status"; }`;
    const adversarialCases = [
      `.dos { content: none; } ${"\\5c ".repeat(30_000)}.end { color: red; }`,
      `.cm { color: blue; } ${"\\/\\*".repeat(30_000)}`,
      `.ns { background: ${"image-set(".repeat(2_400)}url("data:image/png;base64,AA==")${")".repeat(2_400)}; }`,
      `${"</style ".repeat(15_000)}.end { color: red; }`,
      `${"@import {".repeat(12_000)}.end { color: red; }`,
      `${"a/**/".repeat(20_000)}.end { color: red; }`,
      commentJoinInput,
      importJoinInput,
      importInString,
    ];
    for (const sample of adversarialCases) {
      const t0 = performance.now();
      const first = sanitizeCustomCss(sample);
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, "Wall-clock limit").toBeLessThan(150);
      expect(sanitizeCustomCss(first)).toBe(first);
    }
    expect(sanitizeCustomCss(commentJoinInput)).toContain(".survive");
    expect(sanitizeCustomCss(importJoinInput)).toContain(".survive2");
    expect(sanitizeCustomCss(importInString)).toBe(importInString);
    // CSS comments must separate fusing tokens (`1px/**/2px` -> `1px 2px`, `1/**/.5` -> `1 .5`,
    // `Café/**/Bold` -> `Café Bold`, and escaped `Caf\e9 /**/Bold` -> `Café Bold`)
    // WITHOUT breaking compound selectors (`.a/**/.b` -> `.a.b`, `.c1/**/.b` -> `.c1.b`, `.café/**/.bold` -> `.café.bold`).
    expect(sanitizeCustomCss(`.m { margin: 1px/**/2px; flex: 1/**/.5; font-family: Café/**/Bold; }`)).toBe(
      `.m { margin: 1px 2px; flex: 1 .5; font-family: Café Bold; }`,
    );
    expect(sanitizeCustomCss(`p { font-family: Caf\\e9 /**/Bold; }`)).toBe(`p { font-family: Café Bold; }`);
    expect(sanitizeCustomCss(`.a/**/.b, .c1/**/.b, .café/**/.bold, div/**/[data-x], a/**/:hover { color: red; }`)).toBe(
      `.a.b, .c1.b, .café.bold, div[data-x], a:hover { color: red; }`,
    );
    expect(sanitizeCustomCss(`.a { background: u/**/rl("https://evil.example/bg.png"); }`)).not.toMatch(/\burl\s*\(/i);
    // CSS that starts under 128 KB but expands past 128 KB during sanitization (e.g. escaping quoted `</style>`)
    // MUST be rejected immediately so saved state never exceeds the limit on reload.
    const expandingCss = `.x { content: "${"</style>".repeat(15_300)}"; }`;
    expect(expandingCss.length).toBeLessThanOrEqual(128 * 1024);
    expect(() => sanitizeCustomCss(expandingCss)).toThrow(/exceeds/i);
    expect(() => validateSurface({ id: "expanding-css", kind: "style", css: expandingCss })).toThrow(/exceeds/i);
    // Multi-byte UTF-8 CSS under 131,072 UTF-16 code units but over 131,072 UTF-8 bytes MUST also be rejected.
    const multibyteCss = `.x { content: "${"é".repeat(70_000)}"; }`;
    expect(multibyteCss.length).toBeLessThan(128 * 1024);
    expect(Buffer.byteLength(multibyteCss, "utf8")).toBeGreaterThan(128 * 1024);
    expect(() => sanitizeCustomCss(multibyteCss)).toThrow(/exceeds/i);
  });

  it("compiles enabled styles in order with !important tokens and returns empty CSS when suspended", () => {
    const s1 = validateSurface({ id: "s-late", kind: "style", order: 2, tokens: { "--column": "900px", "--accent": "#ff00aa" } });
    const s2 = validateSurface({ id: "s-early", kind: "style", order: 1, css: ".toolbar { opacity: 0.95; }" });
    const s3 = validateSurface({ id: "s-off", kind: "style", enabled: false, css: ".off { color: red; }" });
    const state: LiveUiState = {
      version: 1,
      suspended: false,
      openModalId: null,
      revision: 1,
      surfaces: [s1, s2, s3],
      undoCount: 0,
    };
    const compiled = compileLiveCss(state);
    expect(compiled.indexOf("s-early")).toBeLessThan(compiled.indexOf("s-late"));
    expect(compiled).toContain("--column: 900px !important;");
    expect(compiled).toContain("--accent: #ff00aa !important;");
    expect(compiled).not.toContain("s-off");
    expect(compileLiveCss({ ...state, suspended: true })).toBe("");
  });
});

describe("Live UI validation and template interpolation", () => {
  it("keeps saved footer controls above Projects when loading an older layout", () => {
    expect(validateSurface({
      id: "zen", kind: "button", slot: "sidebar-footer", label: "Zen", action: { type: "toggle-style", styleId: "zen" },
    })).toMatchObject({ slot: "sidebar-nav" });
    expect(validateSurface({
      id: "notes", kind: "widget", slot: "sidebar-bottom", title: "Notes", body: "Remember tests",
    })).toMatchObject({ slot: "sidebar-top" });
  });

  it("validates every surface kind and rejects malformed specs", () => {
    expect(validateSurface({ id: "btn-1", kind: "button", slot: "toolbar", label: "Zen", action: { type: "toggle-style", styleId: "zen" } }).kind).toBe("button");
    expect(validateSurface({ id: "mod-1", kind: "modal", title: "Hello", fields: [{ id: "topic", label: "Topic", type: "text" }] }).kind).toBe("modal");
    expect(validateSurface({ id: "ban-1", kind: "banner", slot: "top", text: "Study Sprint", dismissible: true }).kind).toBe("banner");
    expect(validateSurface({ id: "wid-1", kind: "widget", slot: "floating", title: "Notes", body: "Remember tests" }).kind).toBe("widget");
    expect(validateSurface({ id: "cmd-1", kind: "command", label: "Open Notes", action: { type: "open-modal", modalId: "mod-1" } }).kind).toBe("command");

    expect(() => validateSurface({ id: "Bad Id!", kind: "style", css: "a{}" })).toThrow(/Invalid id/);
    // IDs over 64 chars must be rejected outright, never silently truncated to collide with a 64-char ID.
    expect(() => validateSurface({ id: "a".repeat(65), kind: "style", css: "a{}" })).toThrow(/Invalid id/);
    expect(() => validateAction({ type: "open-modal", modalId: "m".repeat(65) })).toThrow(/Invalid action\.modalId/);
    expect(() =>
      validateSurface({
        id: "btn-overlong-ref",
        kind: "button",
        slot: "toolbar",
        label: "Test",
        action: { type: "close-modal" },
        activeWhenStyleId: "s".repeat(65),
      }),
    ).toThrow(/Invalid button\.activeWhenStyleId/);
    expect(() =>
      validateSurface({
        id: "btn-overlong-ref2",
        kind: "button",
        slot: "toolbar",
        label: "Test",
        action: { type: "close-modal" },
        activeWhenSurfaceId: "u".repeat(65),
      }),
    ).toThrow(/Invalid button\.activeWhenSurfaceId/);
    expect(() => validateSurface({ id: "empty-style", kind: "style" })).toThrow(/needs `tokens` and\/or `css`/);
    // Comment-only CSS must be rejected up front rather than saving `css: ""` and failing on reload.
    expect(() => validateSurface({ id: "comment-only-style", kind: "style", css: "/* just a comment */" })).toThrow(/needs `tokens` and\/or `css`/);
    expect(() => validateAction({ type: "open-url", url: "javascript:alert(1)" })).toThrow(/http:\/\/ or https:\/\//);
    expect(() => validateAction({ type: "run-command", command: "x".repeat(UI_MAX_COMMAND_CHARS + 1) })).toThrow(/limit/);
    // Auto-submit prompts must fit inside the native confirmation detail limit; prefill-only prompts may be longer.
    expect(() => validateAction({ type: "send-prompt", prompt: "x".repeat(UI_MAX_CONFIRM_DETAIL + 1), submit: true })).toThrow(/auto-submit/);
    expect(validateAction({ type: "send-prompt", prompt: "x".repeat(UI_MAX_CONFIRM_DETAIL + 500) }).type).toBe("send-prompt");
    // A URL under 2048 raw chars whose percent-encoding pushes the normalized URL past 2048 chars must also be rejected.
    expect(() => validateAction({ type: "open-url", url: `https://example.com/${"é".repeat(500)}` })).toThrow(/limit/);
    expect(() =>
      validateAction({
        type: "sequence",
        actions: [{ type: "sequence", actions: [{ type: "close-modal" }] }],
      }),
    ).toThrow(/Nested sequence/);
  });

  it("confirmLiveUiAction defaults to Cancel and refuses oversized details without prompting", async () => {
    const seen: unknown[] = [];
    const allow = await confirmLiveUiAction(
      { title: "Run?", message: "Allow command?", detail: "echo hi", confirmLabel: "Run" },
      async (opts) => {
        seen.push(opts);
        return { response: 1 };
      },
    );
    expect(allow).toBe(true);
    expect(seen[0]).toMatchObject({
      type: "question",
      buttons: ["Cancel", "Run"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      detail: "echo hi",
    });

    const cancel = await confirmLiveUiAction(
      { title: "Run?", message: "Allow command?", detail: "echo hi", confirmLabel: "Run" },
      async () => ({ response: 0 }),
    );
    expect(cancel).toBe(false);

    // Oversized detail (> 4000 chars) or message (> 1000 chars) must fail closed without showing a truncated prompt.
    const spyBox = vi.fn(async () => ({ response: 1 }));
    const refused = await confirmLiveUiAction(
      { title: "Run?", message: "Allow command?", detail: "a".repeat(UI_MAX_CONFIRM_DETAIL + 1), confirmLabel: "Run" },
      spyBox,
    );
    expect(refused).toBe(false);
    const refusedMessage = await confirmLiveUiAction(
      { title: "Run?", message: "m".repeat(UI_MAX_CONFIRM_MESSAGE + 1), detail: "echo hi", confirmLabel: "Run" },
      spyBox,
    );
    expect(refusedMessage).toBe(false);
    expect(spyBox).not.toHaveBeenCalled();

    // A main-process Pause/Resume while the OS dialog is open must void approval.
    let epoch: number | null = 3;
    const pausedDuringDialog = await confirmLiveUiAction(
      { title: "Run?", message: "Allow?", detail: "echo hi", confirmLabel: "Run" },
      async () => {
        epoch = 4;
        return { response: 1 };
      },
      () => epoch,
    );
    expect(pausedDuringDialog).toBe(false);
  });

  it("interpolates modal form values into action templates", () => {
    expect(interpolateTemplate("Review {{branch}} (strict={{strict}}, n={{count}})", { branch: "main", strict: true, count: 3 }))
      .toBe("Review main (strict=yes, n=3)");

    const action = interpolateAction(
      {
        type: "sequence",
        actions: [
          { type: "send-prompt", prompt: "Explain {{topic}} at level {{level}}" },
          { type: "open-url", url: "https://example.com/search?q={{topic}}" },
          { type: "notify", message: "Sent {{topic}}", tone: "done" },
        ],
      },
      { topic: "eigenvectors", level: 2 },
    );
    expect(action).toEqual({
      type: "sequence",
      actions: [
        { type: "send-prompt", prompt: "Explain eigenvectors at level 2" },
        { type: "open-url", url: "https://example.com/search?q=eigenvectors" },
        { type: "notify", message: "Sent eigenvectors", tone: "done" },
      ],
    });

    // Validating a modal surface with a path placeholder (with or without spaces) must preserve `{{path}}` so interpolation works after save.
    const modal = validateSurface({
      id: "url-template-modal",
      kind: "modal",
      title: "Docs",
      fields: [{ id: "path", label: "Path", type: "text" }],
      buttons: [
        { id: "go", label: "Open", action: { type: "open-url", url: "https://example.com/{{path}}" } },
        { id: "go-spaced", label: "Open Spaced", action: { type: "open-url", url: "https://example.com/{{ path }}" } },
      ],
    });
    expect(modal.kind).toBe("modal");
    if (modal.kind === "modal" && modal.content.kind === "structured") {
      const savedAction = modal.content.buttons![0]!.action!;
      const savedSpaced = modal.content.buttons![1]!.action!;
      expect(savedAction).toEqual({ type: "open-url", url: "https://example.com/{{path}}" });
      expect(savedSpaced).toEqual({ type: "open-url", url: "https://example.com/{{path}}" });
      expect(interpolateAction(savedAction, { path: "docs/intro" })).toEqual({
        type: "open-url",
        url: "https://example.com/docs/intro",
      });
      expect(interpolateAction(savedSpaced, { path: "docs/spaced" })).toEqual({
        type: "open-url",
        url: "https://example.com/docs/spaced",
      });
    }
  });

  it("validates all built-in starter bundles and computes stable content hashes", () => {
    for (const starter of LIVE_UI_STARTERS) {
      expect(starter.surfaces.length).toBeGreaterThan(0);
      for (const surface of starter.surfaces) {
        expect(validateSurface(surface).id).toBe(surface.id);
      }
    }
    expect(uiContentHash("<div>A</div>")).toBe(uiContentHash("<div>A</div>"));
    expect(uiContentHash("<div>A</div>")).not.toBe(uiContentHash("<div>B</div>"));
  });
});

describe("LiveUiHost persistence, security, concurrency, MCP tools, and frame protocol", () => {
  let root: string;
  let workspaceDir: string;
  let outsideDir: string;
  let settings: Settings;
  let themeList: ThemeInfo[];
  let changes: LiveUiState[];
  let host: LiveUiHost;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "klein-live-ui-"));
    workspaceDir = await mkdtemp(join(tmpdir(), "klein-live-ui-cwd-"));
    outsideDir = await mkdtemp(join(tmpdir(), "klein-live-ui-out-"));
    settings = structuredClone(DEFAULT_SETTINGS);
    themeList = [...BUILTIN_THEMES];
    changes = [];
    host = new LiveUiHost({
      root,
      mcpScript: join(root, "ui-mcp.mjs"),
      onChange: (state) => changes.push(state),
      appearance: {
        getSettings: () => settings,
        updateSettings: (patch) => {
          settings = { ...settings, ...patch };
          return settings;
        },
        listThemes: () => themeList,
        createTheme: async (input) => {
          const created: ThemeInfo = {
            id: `custom:${input.id}.json`,
            name: input.name,
            source: "custom",
            file: `${input.id}.json`,
            ...(input.light !== undefined ? { light: input.light } : {}),
            ...(input.dark !== undefined ? { dark: input.dark } : {}),
          };
          themeList = [...themeList, created];
          return created;
        },
      },
    });
    await host.start();
  });

  afterEach(async () => {
    blockedWrite.prefix = "";
    blockedWrite.attempts = 0;
    await host.close();
    await rm(root, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(outsideDir, { recursive: true, force: true });
  });

  it("applies bundles atomically, persists across restarts, and undoes in one step", async () => {
    const starter = LIVE_UI_STARTERS[0]!;
    const result = await host.call("chat-1", "apply_ui_bundle", {
      surfaces: starter.surfaces,
      openModalId: "focus-pomodoro-modal",
    }, workspaceDir, "ask");
    expect(result.isError).not.toBe(true);
    expect(host.snapshot().surfaces).toHaveLength(2);
    expect(host.snapshot().openModalId).toBe("focus-pomodoro-modal");
    expect(host.surfaceHtml("focus-pomodoro-modal")).toContain("pomo-clock");
    expect(changes.length).toBeGreaterThan(0);

    // Reload from disk in a fresh host instance.
    const reloaded = new LiveUiHost({ root, mcpScript: join(root, "ui-mcp.mjs") });
    await reloaded.start();
    expect(reloaded.snapshot().surfaces.map((s) => s.id)).toEqual(["focus-pomodoro-modal", "focus-pomodoro-btn"]);
    await reloaded.close();

    // Undo rolls back the whole bundle in one step.
    const undone = await host.call("chat-1", "undo_ui", {}, workspaceDir, "ask");
    expect(undone.isError).not.toBe(true);
    expect(host.snapshot().surfaces).toHaveLength(0);
    expect(host.snapshot().openModalId).toBeNull();
  });

  it("serializes concurrent bundles so neither overwrites the other", async () => {
    const htmlA = join(workspaceDir, "a.html");
    const htmlB = join(workspaceDir, "b.html");
    await writeFile(htmlA, "<div>A</div>");
    await writeFile(htmlB, "<div>B</div>");

    await Promise.all([
      host.applyBundle([{ id: "w-a", kind: "widget", slot: "floating", title: "A", htmlPath: htmlA } as never], { cwd: workspaceDir }),
      host.applyBundle([{ id: "w-b", kind: "widget", slot: "floating", title: "B", htmlPath: htmlB } as never], { cwd: workspaceDir }),
    ]);
    const ids = host.snapshot().surfaces.map((s) => s.id).sort();
    expect(ids).toEqual(["w-a", "w-b"]);
  });

  it("blocks mutating MCP tools in read-only mode while still allowing inspect_ui", async () => {
    const inspect = await host.call("chat-ro", "inspect_ui", {}, workspaceDir, "read-only");
    expect(inspect.isError).not.toBe(true);

    for (const [tool, args] of [
      ["upsert_surface", { id: "ro-css", kind: "style", tokens: { "--column": "900px" } }],
      ["apply_ui_bundle", { surfaces: [{ id: "ro-css", kind: "style", tokens: { "--column": "900px" } }] }],
      ["remove_surface", { id: "ro-css" }],
      ["toggle_surface", { id: "ro-css" }],
      ["open_modal", { modal: { id: "ro-m", title: "M", body: "x" } }],
      ["close_modal", {}],
      ["set_appearance", { theme: "dark" }],
      ["undo_ui", {}],
      ["reset_ui", {}],
    ] as const) {
      const res = await host.call("chat-ro", tool, args as Record<string, unknown>, workspaceDir, "read-only");
      expect(res.isError, tool).toBe(true);
    }
    expect(host.snapshot().surfaces).toHaveLength(0);
    expect(settings.theme).toBe("system");
  });

  it("enforces read-only dynamically after setMode over MCP HTTP transport", async () => {
    const httpHost = new LiveUiHost({
      root,
      mcpScript: join(root, "ui-mcp.mjs"),
      platform: "win32",
    });
    await httpHost.start();
    const attached = await httpHost.attach("chat-http", "ask", workspaceDir);
    expect(attached.config.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    httpHost.bindSession("sess-1", attached.token);

    const callHttp = (name: string, args: Record<string, unknown>) =>
      fetch(attached.config.url!, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }).then((r) => r.json() as Promise<{ result?: { isError?: boolean } }>);

    const okRes = await callHttp("upsert_surface", {
      id: "http-btn",
      kind: "button",
      slot: "toolbar",
      label: "Hi",
      action: { type: "notify", message: "Yo" },
    });
    expect(okRes.result?.isError).not.toBe(true);
    expect(httpHost.snapshot().surfaces.some((s) => s.id === "http-btn")).toBe(true);

    // Switching the chat to read-only or Claude plan mode immediately blocks further mutations.
    httpHost.setMode("sess-1", "read-only");
    const blocked = await callHttp("remove_surface", { id: "http-btn" });
    expect(blocked.result?.isError).toBe(true);
    expect(httpHost.snapshot().surfaces.some((s) => s.id === "http-btn")).toBe(true);

    httpHost.setMode("sess-1", "plan");
    const blockedPlan = await callHttp("set_appearance", { theme: "dark" });
    expect(blockedPlan.result?.isError).toBe(true);

    // Queued mutation started while writable must still abort if mode flips to plan before it runs.
    let mode = "ask";
    const first = host.upsert({ id: "q-1", kind: "style", tokens: { "--column": "820px" } });
    const queued = host.call("chat-q", "remove_surface", { id: "q-1" }, workspaceDir, () => mode);
    mode = "plan";
    const [, rQueued] = await Promise.all([first, queued]);
    expect(rQueued.isError).toBe(true);
    expect(host.snapshot().surfaces.some((s) => s.id === "q-1")).toBe(true);

    httpHost.detach("sess-1");
    await httpHost.close();
  });

  it("confines htmlPath and cssPath to the chat cwd and rejects escapes and symlinks", async () => {
    const insideHtml = join(workspaceDir, "widget.html");
    const insideCss = join(workspaceDir, "tweak.css");
    const secretHtml = join(outsideDir, "secret.html");
    const escapeLink = join(workspaceDir, "link.html");
    await writeFile(insideHtml, "<div>Hello from workspace</div>");
    await writeFile(insideCss, ".toolbar { border-bottom-width: 2px; }");
    await writeFile(secretHtml, "<div>TOP SECRET</div>");
    await symlink(secretHtml, escapeLink);

    const r1 = await host.call("chat-1", "upsert_surface", {
      id: "file-widget",
      kind: "widget",
      slot: "floating",
      title: "From File",
      htmlPath: insideHtml,
    }, workspaceDir, "ask");
    expect(r1.isError).not.toBe(true);
    expect(host.surfaceHtml("file-widget")).toBe("<div>Hello from workspace</div>");

    const r2 = await host.call("chat-1", "upsert_surface", {
      id: "file-css",
      kind: "style",
      name: "From CSS File",
      cssPath: insideCss,
    }, workspaceDir, "ask");
    expect(r2.isError).not.toBe(true);

    // Outside cwd rejected.
    const outside = await host.call("chat-1", "upsert_surface", {
      id: "bad-outside",
      kind: "widget",
      slot: "floating",
      title: "Bad",
      htmlPath: secretHtml,
    }, workspaceDir, "ask");
    expect(outside.isError).toBe(true);

    // Symlink pointing outside cwd rejected.
    const escaped = await host.call("chat-1", "upsert_surface", {
      id: "bad-symlink",
      kind: "widget",
      slot: "floating",
      title: "Bad",
      htmlPath: escapeLink,
    }, workspaceDir, "ask");
    expect(escaped.isError).toBe(true);

    // Missing cwd rejected.
    const noCwd = await host.call("chat-1", "upsert_surface", {
      id: "bad-nocwd",
      kind: "widget",
      slot: "floating",
      title: "Bad",
      htmlPath: insideHtml,
    }, undefined, "ask");
    expect(noCwd.isError).toBe(true);
  });

  it("supports inspect_ui, toggle, open/close modal, remove, reset, collapse without touching updatedAt, and safe-mode suspend even if disk is unwritable", async () => {
    await host.call("chat-1", "upsert_surface", {
      id: "zen-css",
      kind: "style",
      name: "Zen Mode",
      tokens: { "--column": "860px" },
    }, workspaceDir, "ask");
    await host.call("chat-1", "upsert_surface", {
      id: "notes-w",
      kind: "widget",
      slot: "floating",
      title: "Notes",
      html: "<div>hi</div>",
    }, workspaceDir, "ask");
    const beforeCollapse = host.snapshot().surfaces.find((s) => s.id === "notes-w")?.updatedAt;
    await host.setCollapsed("notes-w", true);
    expect(host.snapshot().surfaces.find((s) => s.id === "notes-w")?.updatedAt).toBe(beforeCollapse);

    await host.call("chat-1", "open_modal", {
      modal: { id: "quick-check", title: "Quick Check-in", body: "How is studying going?" },
    }, workspaceDir, "ask");
    expect(host.snapshot().openModalId).toBe("quick-check");

    // Simulate an unwritable disk:
    // - Ordinary mutations MUST fail and roll back cleanly without changing visible state.
    // - setSuspended(true) MUST still pause and broadcast immediately.
    blockedWrite.prefix = join(root, ".state.json.tmp-");
    const changesBeforeFail = changes.length;
    await expect(host.toggle("zen-css")).rejects.toMatchObject({ code: "EACCES" });
    expect(host.snapshot().surfaces.find((s) => s.id === "zen-css")?.enabled).toBe(true);
    expect(changes.length).toBe(changesBeforeFail);

    const paused = await host.setSuspended(true);
    expect(paused.suspended).toBe(true);
    expect(paused.openModalId).toBeNull();
    expect(changes.at(-1)?.suspended).toBe(true);
    // Pause broadcasts before its best-effort persistence, which must fail too.
    await vi.waitFor(() => expect(blockedWrite.attempts).toBeGreaterThanOrEqual(2));
    blockedWrite.prefix = "";

    const blocked = await host.call("chat-1", "open_modal", { modalId: "quick-check" }, workspaceDir, "ask");
    expect(blocked.isError).toBe(true);

    // Inline open_modal while paused must fail WITHOUT installing the surface or pushing undo.
    const countBeforeInline = host.snapshot().surfaces.length;
    const undoBeforeInline = host.snapshot().undoCount;
    const blockedInline = await host.call(
      "chat-1",
      "open_modal",
      { modal: { id: "inline-while-paused", title: "Blocked", body: "No" } },
      workspaceDir,
      "ask",
    );
    expect(blockedInline.isError).toBe(true);
    expect(host.snapshot().surfaces).toHaveLength(countBeforeInline);
    expect(host.snapshot().surfaces.some((s) => s.id === "inline-while-paused")).toBe(false);
    expect(host.snapshot().undoCount).toBe(undoBeforeInline);

    await host.setSuspended(false);
    await host.call("chat-1", "open_modal", { modalId: "quick-check" }, workspaceDir, "ask");
    expect(host.snapshot().openModalId).toBe("quick-check");
    await host.call("chat-1", "close_modal", {}, workspaceDir, "ask");
    expect(host.snapshot().openModalId).toBeNull();

    await host.call("chat-1", "toggle_surface", { id: "zen-css" }, workspaceDir, "ask");
    expect(host.snapshot().surfaces.find((s) => s.id === "zen-css")?.enabled).toBe(false);

    await host.call("chat-1", "reset_ui", { kind: "modal" }, workspaceDir, "ask");
    expect(host.snapshot().surfaces.some((s) => s.id === "quick-check")).toBe(false);
  });

  it("supports set_appearance including creating and activating a custom theme, validates all fields before side effects, preserves concurrent backdrop edits, and blocks symlinks", async () => {
    const createCountBefore = themeList.length;
    // Invalid sibling fields (theme, unknown colorTheme, invalid backdrop value/key) must ALL fail BEFORE createTheme runs.
    for (const invalidArgs of [
      { theme: "neon-invalid" },
      { colorTheme: "does-not-exist" },
      { backdrop: { enabled: "false" } },
      { backdrop: { rendering: "vector" } },
      { backdrop: { strength: 5 } },
      { backdrop: { unknownKey: true } },
      { backdrop: {} },
    ]) {
      const bad = await host.call("chat-1", "set_appearance", {
        ...invalidArgs,
        createTheme: {
          id: "should-not-exist",
          name: "Should Not Exist",
          dark: { background: "#0d1715", foreground: "#e4f2ec", accent: "#34d399" },
        },
      }, workspaceDir, "ask");
      expect(bad.isError, JSON.stringify(invalidArgs)).toBe(true);
    }
    expect(themeList).toHaveLength(createCountBefore);

    const res = await host.call("chat-1", "set_appearance", {
      theme: "dark",
      createTheme: {
        id: "midnight-jade",
        name: "Midnight Jade",
        dark: { background: "#0d1715", foreground: "#e4f2ec", accent: "#34d399" },
      },
    }, workspaceDir, "ask");
    expect(res.isError).not.toBe(true);
    expect(settings.theme).toBe("dark");
    expect(settings.colorTheme).toBe("custom:midnight-jade.json");
    expect(themeList.some((t) => t.id === "custom:midnight-jade.json")).toBe(true);

    // Theme writer must refuse symlinks, directories, and FIFOs immediately (never following or hanging).
    const themesDir = join(root, "themes");
    const outsideTarget = join(outsideDir, "victim.json");
    await writeFile(outsideTarget, "DO NOT TOUCH");
    await writeCustomThemeFile(themesDir, "good-theme.json", '{"name":"Good"}');
    expect(await readFile(join(themesDir, "good-theme.json"), "utf8")).toBe('{"name":"Good"}');
    await symlink(outsideTarget, join(themesDir, "linked.json"));
    await expect(writeCustomThemeFile(themesDir, "linked.json", '{"name":"Evil"}')).rejects.toThrow(/symlink/i);
    expect(await readFile(outsideTarget, "utf8")).toBe("DO NOT TOUCH");
    await mkdir(join(themesDir, "dir-theme.json"));
    await expect(writeCustomThemeFile(themesDir, "dir-theme.json", '{"name":"Dir"}')).rejects.toThrow(/regular file/i);
    if (process.platform !== "win32") {
      const fifoPath = join(themesDir, "fifo-theme.json");
      await execFileAsync("mkfifo", [fifoPath]);
      await expect(writeCustomThemeFile(themesDir, "fifo-theme.json", '{"name":"Fifo"}')).rejects.toThrow(/regular file/i);
      // ThemeLibrary.refresh() must also ignore an unrelated FIFO in the themes folder without blocking!
      const themeLib = new ThemeLibrary({ dir: themesDir, onChange: () => {} });
      const loaded = await themeLib.refresh();
      expect(loaded.some((t) => t.id === "custom:good-theme.json")).toBe(true);
      expect(loaded.some((t) => t.id === "custom:fifo-theme.json")).toBe(false);
    }

    // Revoking authorization right before atomic rename in writeCustomThemeFile must leave NO destination file behind.
    let checks = 0;
    await expect(
      writeCustomThemeFile(themesDir, "never-created.json", '{"name":"Revoked"}', () => {
        checks += 1;
        // 1st check at entry, 2nd after mkdir, 3rd synchronously right before renameSync.
        if (checks >= 3) throw new Error("revoked right before rename");
      }),
    ).rejects.toThrow(/revoked/);
    await expect(readFile(join(themesDir, "never-created.json"), "utf8")).rejects.toThrow();

    // Concurrent backdrop change made while createTheme is awaiting must be preserved (not reverted).
    let dynamicMode = "ask";
    let liveSettings = structuredClone(DEFAULT_SETTINGS);
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const concurrentHost = new LiveUiHost({
      root,
      mcpScript: join(root, "ui-mcp.mjs"),
      appearance: {
        getSettings: () => liveSettings,
        updateSettings: (patch) => {
          liveSettings = {
            ...liveSettings,
            ...patch,
            ...(patch.backdrop !== undefined ? { backdrop: { ...liveSettings.backdrop, ...patch.backdrop } } : {}),
          };
          return liveSettings;
        },
        listThemes: () => themeList,
        createTheme: async (input) => {
          await createGate;
          return { id: `custom:${input.id}.json`, name: input.name, source: "custom", file: `${input.id}.json` };
        },
      },
    });
    await concurrentHost.start();
    const pendingBackdrop = concurrentHost.call(
      "chat-backdrop",
      "set_appearance",
      {
        backdrop: { strength: 0.7 },
        createTheme: {
          id: "concurrent-theme",
          name: "Concurrent",
          dark: { background: "#101010", foreground: "#eeeeee", accent: "#55aaff" },
        },
      },
      workspaceDir,
      () => dynamicMode,
    );
    await Promise.resolve();
    // User updates backdrop image while createTheme is still running.
    liveSettings = { ...liveSettings, backdrop: { ...liveSettings.backdrop, image: "mountain.jpg" } };
    releaseCreate();
    const backdropRes = await pendingBackdrop;
    expect(backdropRes.isError).not.toBe(true);
    expect(liveSettings.backdrop.image).toBe("mountain.jpg");
    expect(liveSettings.backdrop.strength).toBe(0.7);

    // Flipping permission mode to `plan` OR aborting/revoking while createTheme is awaiting must abort updateSettings.
    let releaseFlip!: () => void;
    const flipGate = new Promise<void>((resolve) => {
      releaseFlip = resolve;
    });
    const gatedHost = new LiveUiHost({
      root,
      mcpScript: join(root, "ui-mcp.mjs"),
      appearance: {
        getSettings: () => liveSettings,
        updateSettings: (patch) => {
          liveSettings = { ...liveSettings, ...patch };
          return liveSettings;
        },
        listThemes: () => themeList,
        createTheme: async (input) => {
          await flipGate;
          return { id: `custom:${input.id}.json`, name: input.name, source: "custom", file: `${input.id}.json` };
        },
      },
    });
    await gatedHost.start();
    const abortController = new AbortController();
    const themeBeforeAbort = liveSettings.theme;
    const pendingAborted = gatedHost.call(
      "chat-abort",
      "set_appearance",
      {
        theme: "light",
        createTheme: {
          id: "abort-theme",
          name: "Abort Theme",
          light: { background: "#ffffff", foreground: "#111111", accent: "#2255cc" },
        },
      },
      workspaceDir,
      () => dynamicMode,
      abortController.signal,
    );
    await Promise.resolve();
    abortController.abort();
    releaseFlip();
    const abortedRes = await pendingAborted;
    expect(abortedRes.isError).toBe(true);
    expect(liveSettings.theme).toBe(themeBeforeAbort);

    // Revoking an attached session over the real HTTP MCP transport aborts an in-flight call waiting behind createTheme.
    let enteredHttpTheme!: () => void;
    const httpThemeEntered = new Promise<void>((resolve) => {
      enteredHttpTheme = resolve;
    });
    let releaseHttpTheme!: () => void;
    const httpThemeGate = new Promise<void>((resolve) => {
      releaseHttpTheme = resolve;
    });
    let themeWrittenAfterRevoke = false;
    const httpHost = new LiveUiHost({
      root,
      mcpScript: join(root, "ui-mcp.mjs"),
      platform: "win32",
      appearance: {
        getSettings: () => liveSettings,
        updateSettings: (patch) => {
          liveSettings = { ...liveSettings, ...patch };
          return liveSettings;
        },
        listThemes: () => themeList,
        createTheme: async (input, assertAllowed) => {
          enteredHttpTheme();
          await httpThemeGate;
          assertAllowed?.();
          themeWrittenAfterRevoke = true;
          return { id: `custom:${input.id}.json`, name: input.name, source: "custom", file: `${input.id}.json` };
        },
      },
    });
    await httpHost.start();
    await httpHost.upsert({ id: "rev-1", kind: "style", tokens: { "--column": "800px" } });
    const attached = await httpHost.attach("chat-revoke", "ask", workspaceDir);
    httpHost.bindSession("sess-revoke", attached.token);
    const themeBeforeRevoke = liveSettings.theme;
    const httpCall = fetch(attached.config.url!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "set_appearance",
          arguments: {
            theme: "light",
            createTheme: {
              id: "revoked-theme",
              name: "Revoked",
              light: { background: "#ffffff", foreground: "#111111", accent: "#2255cc" },
            },
          },
        },
      }),
    }).then(async (r) => ({ status: r.status, body: await r.text() }));
    // Wait deterministically until the HTTP call actually enters createTheme, then revoke the real session token.
    await httpThemeEntered;
    httpHost.detach("sess-revoke");
    releaseHttpTheme();
    const httpRes = await httpCall;
    // Aborting the real HTTP MCP transport yields either 202 (cancelled, empty body) or an error result.
    expect(httpRes.status === 202 || (JSON.parse(httpRes.body) as { result?: { isError?: boolean } }).result?.isError === true).toBe(true);
    expect(themeWrittenAfterRevoke).toBe(false);
    expect(liveSettings.theme).toBe(themeBeforeRevoke);
    expect(httpHost.snapshot().surfaces.some((s) => s.id === "rev-1")).toBe(true);

    // Revoking authorization right before `renameSync` inside `#enqueueSave` must leave BOTH memory AND state.json unchanged,
    // AND neither `surfaceHtml()`, `snapshot().openModalId`, nor `snapshot().undoCount` may leak tentative uncommitted edits.
    await httpHost.upsert({ id: "rev-widget", kind: "widget", slot: "floating", title: "Old", html: "<div>SAFE_OLD</div>" });
    const committedUndoBefore = httpHost.snapshot().undoCount;
    let htmlSeenDuringPendingSave: string | null = null;
    let modalSeenDuringPendingSave: string | null = "unset";
    let undoSeenDuringPendingSave = -1;
    let saveChecks = 0;
    await expect(
      httpHost.applyBundle(
        [
          { id: "rev-widget", kind: "widget", slot: "floating", title: "New", html: "<div>TENTATIVE_UNAUTH</div>" },
          { id: "rev-modal", kind: "modal", title: "Tentative", body: "Nope" },
        ],
        {
          openModalId: "rev-modal",
          assertAllowed: () => {
            saveChecks += 1;
            // At the check inside #enqueueSave (after working state was tentatively mutated, before renameSync),
            // committed getters must still expose only committed HTML, openModalId, and undoCount!
            if (saveChecks >= 4) {
              htmlSeenDuringPendingSave = httpHost.surfaceHtml("rev-widget");
              modalSeenDuringPendingSave = httpHost.snapshot().openModalId;
              undoSeenDuringPendingSave = httpHost.snapshot().undoCount;
            }
            if (saveChecks >= 7) throw new Error("revoked before state.json rename");
          },
        },
      ),
    ).rejects.toThrow(/revoked before state\.json rename/);
    expect(htmlSeenDuringPendingSave).toBe("<div>SAFE_OLD</div>");
    expect(modalSeenDuringPendingSave).toBeNull();
    expect(undoSeenDuringPendingSave).toBe(committedUndoBefore);
    expect(httpHost.surfaceHtml("rev-widget")).toBe("<div>SAFE_OLD</div>");
    expect(httpHost.snapshot().openModalId).toBeNull();
    expect(httpHost.snapshot().undoCount).toBe(committedUndoBefore);
    const onDiskAfterRevoke = JSON.parse(await readFile(join(root, "state.json"), "utf8")) as {
      surfaces: { id: string; content?: { html?: string } }[];
    };
    expect(onDiskAfterRevoke.surfaces.find((s) => s.id === "rev-widget")?.content?.html).toBe("<div>SAFE_OLD</div>");
    expect(onDiskAfterRevoke.surfaces.some((s) => s.id === "rev-modal")).toBe(false);

    await httpHost.close();
    await concurrentHost.close();
    await gatedHost.close();
  });

  it("keeps modals closed on rollback/Undo/Pause, preserves external edits paused during debounce across restart, and rejects >64-char ID collisions", { timeout: 20_000 }, async () => {
    const id64 = "a".repeat(64);
    await host.upsert({ id: id64, kind: "style", tokens: { "--column": "840px" } });
    await expect(host.upsert({ id: `${id64}b`, kind: "style", tokens: { "--column": "900px" } })).rejects.toThrow(/Invalid id/);
    expect(host.snapshot().surfaces.filter((s) => s.id === id64)).toHaveLength(1);

    await host.upsert({ id: "race-modal", kind: "modal", title: "Race", body: "Hello" });
    await host.openModal("race-modal");
    expect(host.snapshot().openModalId).toBe("race-modal");

    // Start a mutation that will fail to persist on disk, and Pause synchronously while it is in flight.
    blockedWrite.prefix = join(root, ".state.json.tmp-");
    const failingToggle = expect(host.toggle(id64)).rejects.toMatchObject({ code: "EACCES" });
    await Promise.resolve();
    await host.setSuspended(true);
    await failingToggle;
    expect(host.snapshot().suspended).toBe(true);
    expect(host.snapshot().openModalId).toBeNull();
    blockedWrite.prefix = "";
    // Resuming after rollback must NOT reopen the modal that Pause closed.
    await host.setSuspended(false);
    expect(host.snapshot().openModalId).toBeNull();

    // Undo while paused must NOT queue a previously open modal to reopen on Resume.
    await host.openModal("race-modal");
    expect(host.snapshot().openModalId).toBe("race-modal");
    await host.toggle(id64); // Push undo snapshot where openModalId === "race-modal"
    await host.setSuspended(true);
    expect(host.snapshot().openModalId).toBeNull();
    await host.undo();
    expect(host.snapshot().openModalId).toBeNull();
    await host.setSuspended(false);
    expect(host.snapshot().openModalId).toBeNull();

    // Pause during an in-flight initial disk reload must preserve BOTH `suspended: true` AND loaded surfaces across restart.
    const reloadHost = new LiveUiHost({ root, mcpScript: join(root, "ui-mcp.mjs") });
    const starting = reloadHost.start();
    await reloadHost.setSuspended(true);
    await starting;
    expect(reloadHost.snapshot().suspended).toBe(true);
    expect(reloadHost.snapshot().openModalId).toBeNull();
    expect(reloadHost.snapshot().surfaces.some((s) => s.id === id64)).toBe(true);
    await reloadHost.close();

    // Watcher reload of our own MCP-created surface (including CSS with blocked url()) must preserve
    // `createdByChatId`, keep CSS idempotent, and NOT trigger a spurious broadcast.
    let watchBroadcasts = 0;
    const watchHost = new LiveUiHost({
      root,
      mcpScript: join(root, "ui-mcp.mjs"),
      onChange: () => {
        watchBroadcasts += 1;
      },
    });
    await watchHost.start();
    await watchHost.setSuspended(false);
    await watchHost.call(
      "chat-creator",
      "upsert_surface",
      { id: "own-write", kind: "style", tokens: { "--column": "800px" }, css: '.x { background: url("https://evil.example/x.png"); }' },
      workspaceDir,
      "ask",
    );
    const broadcastsAfterOwnWrite = watchBroadcasts;
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(watchBroadcasts).toBe(broadcastsAfterOwnWrite);
    expect(watchHost.snapshot().surfaces.find((s) => s.id === "own-write")?.createdByChatId).toBe("chat-creator");

    // External edit written IMMEDIATELY after a save followed IMMEDIATELY (0ms, inside debounce!) by a second upsert
    // must reconcile the external edit first so BOTH survive in memory AND on disk.
    const immediateEdit = validateSurface({ id: "immediate-external", kind: "style", tokens: { "--column": "920px" } });
    await writeFile(
      join(root, "state.json"),
      JSON.stringify({ version: 1, suspended: false, surfaces: [immediateEdit] }, null, 2),
    );
    await watchHost.upsert({ id: "second-upsert", kind: "style", tokens: { "--column": "850px" } });
    expect(watchHost.snapshot().surfaces.map((s) => s.id).sort()).toEqual(["immediate-external", "second-upsert"]);

    // Opening a disabled modal OR calling Undo after an external edit must NEVER erase the external edit!
    await watchHost.upsert({ id: "disabled-modal", kind: "modal", title: "Disabled", body: "Hi", enabled: false });
    const extForModal = validateSurface({ id: "ext-before-modal", kind: "style", tokens: { "--column": "870px" } });
    const currentDisabled = watchHost.snapshot().surfaces.find((s) => s.id === "disabled-modal")!;
    await writeFile(
      join(root, "state.json"),
      JSON.stringify({ version: 1, suspended: false, surfaces: [currentDisabled, extForModal] }, null, 2),
    );
    await watchHost.openModal("disabled-modal");
    expect(watchHost.snapshot().surfaces.some((s) => s.id === "ext-before-modal")).toBe(true);
    const extForUndo = validateSurface({ id: "ext-before-undo", kind: "style", tokens: { "--column": "890px" } });
    await writeFile(
      join(root, "state.json"),
      JSON.stringify({ version: 1, suspended: false, surfaces: [currentDisabled, extForModal, extForUndo] }, null, 2),
    );
    await watchHost.undo();
    expect(watchHost.snapshot().surfaces.some((s) => s.id === "ext-before-undo")).toBe(true);

    // Queueing a mutation after an external `suspended: false` edit and IMMEDIATELY pausing must NEVER reverse Pause!
    const editedSurface = validateSurface({ id: "watched-edit", kind: "style", tokens: { "--column": "960px" } });
    await writeFile(
      join(root, "state.json"),
      JSON.stringify({ version: 1, suspended: false, surfaces: [editedSurface] }, null, 2),
    );
    const queuedAfterEdit = watchHost.upsert({ id: "queued-during-pause", kind: "style", tokens: { "--column": "810px" } });
    await watchHost.setSuspended(true);
    await queuedAfterEdit;
    expect(watchHost.snapshot().suspended).toBe(true);
    await watchHost.close();

    // Restart a fresh host from disk and verify `suspended: true`, `watched-edit`, AND `queued-during-pause` ALL survived!
    const afterRestart = new LiveUiHost({ root, mcpScript: join(root, "ui-mcp.mjs") });
    await afterRestart.start();
    expect(afterRestart.snapshot().suspended).toBe(true);
    expect(afterRestart.snapshot().surfaces.map((s) => s.id).sort()).toEqual(["queued-during-pause", "watched-edit"]);
    await afterRestart.close();

    // verifyExpectedRunDir binds to the pre-approved canonical realpath: retargeting a symlink after approval MUST fail!
    const realWorkspace = await realpath(workspaceDir);
    await expect(verifyExpectedRunDir(workspaceDir, realWorkspace)).resolves.toBe(realWorkspace);
    const dynamicLink = join(outsideDir, "workspace-link");
    await symlink(workspaceDir, dynamicLink);
    const approvedRealDir = await realpath(dynamicLink);
    expect(approvedRealDir).toBe(realWorkspace);
    await expect(verifyExpectedRunDir(dynamicLink, approvedRealDir)).resolves.toBe(realWorkspace);
    // Retarget the symlink to outsideDir after approval -> verification must reject!
    await rm(dynamicLink);
    await symlink(outsideDir, dynamicLink);
    await expect(verifyExpectedRunDir(dynamicLink, approvedRealDir)).rejects.toThrow(/different directory/i);

    // executeVerifiedRun must re-check pauseEpoch AFTER the final await (gated inside the 2nd verifyDir, right before start()).
    let liveEpoch: number | null = 7;
    const startSpy = vi.fn(() => "run-1");
    let verifyCount = 0;
    let enteredFinalVerify!: () => void;
    const finalVerifyEntered = new Promise<void>((resolve) => {
      enteredFinalVerify = resolve;
    });
    let releaseFinalVerify!: () => void;
    const finalVerifyGate = new Promise<void>((resolve) => {
      releaseFinalVerify = resolve;
    });
    const pendingRun = executeVerifiedRun({
      resolveDir: async () => workspaceDir,
      expectedDir: realWorkspace,
      liveUiPauseEpoch: 7,
      getPauseEpoch: () => liveEpoch,
      getEnv: async () => ({}),
      verifyDir: async (raw, exp) => {
        verifyCount += 1;
        if (verifyCount === 2) {
          enteredFinalVerify();
          await finalVerifyGate;
        }
        return verifyExpectedRunDir(raw, exp);
      },
      start: startSpy,
    });
    await finalVerifyEntered;
    // Pause arrives while the final verifyDir await is pending!
    liveEpoch = null;
    releaseFinalVerify();
    await expect(pendingRun).rejects.toThrow(/paused/i);
    expect(startSpy).not.toHaveBeenCalled();

    // Replacing a directory in place at the SAME path after approval must be rejected via pre-captured (dev, ino) identity!
    const swapDir = join(outsideDir, "swappable-dir");
    const swapAside = join(outsideDir, "swappable-dir-old");
    await mkdir(swapDir);
    const swapReal = await realpath(swapDir);
    const swapBefore = await lstat(swapReal);
    await rename(swapDir, swapAside);
    await mkdir(swapDir);
    await expect(
      executeVerifiedRun({
        resolveDir: async () => swapDir,
        expectedDir: swapReal,
        expectedIdentity: { dev: swapBefore.dev, ino: swapBefore.ino },
        getPauseEpoch: () => 1,
        getEnv: async () => ({}),
        start: () => "should-not-run",
      }),
    ).rejects.toThrow(/different directory/i);

    // tools.runCommand enforces expectedRealDir (no lexical fallback!) + expectedIdentity synchronously at point of use.
    // Windows TEMP can use an 8.3 alias. The original spelling, its directory
    // link and the approved canonical target must share one run slot.
    const runLink = join(outsideDir, "run-symlink");
    await symlink(workspaceDir, runLink, "dir");
    expect(() => tools.runCommand(runLink, "echo wrong", () => {}, "proj-1", {}, outsideDir)).toThrow(/different directory/i);
    expect(() =>
      tools.runCommand(join(outsideDir, "does-not-exist"), "echo missing", () => {}, "proj-1", {}, join(outsideDir, "does-not-exist")),
    ).toThrow(/different directory/i);
    expect(() =>
      tools.runCommand(realWorkspace, "echo bad-ino", () => {}, "proj-1", {}, realWorkspace, { dev: -1, ino: -1 }),
    ).toThrow(/different directory/i);
    const runId = tools.runCommand(realWorkspace, "sleep 5", () => {}, "proj-1", {}, realWorkspace);
    try {
      expect(tools.currentRun(workspaceDir)?.runId).toBe(runId);
      expect(tools.currentRun(runLink)?.runId).toBe(runId);
      expect(() => tools.runCommand(runLink, "echo second", () => {}, "proj-1")).toThrow(/already running/i);
    } finally {
      await tools.stopRunsIn(realWorkspace, 200);
    }

    // Even if another process swaps the directory at `dir` AFTER inode verification and BEFORE `spawn`,
    // Linux fd-pinning (`/proc/self/fd/<fd>`) guarantees the child enters the ORIGINAL approved inode.
    if (process.platform === "linux") {
      const pinDir = join(outsideDir, "pin-race-dir");
      const pinAside = join(outsideDir, "pin-race-dir-original");
      await mkdir(pinDir);
      const pinReal = await realpath(pinDir);
      const pinBefore = lstatSync(pinReal);
      let pinAfter: ReturnType<typeof lstatSync> | undefined;
      let capturedOut = "";
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      tools.runCommand(
        pinReal,
        "stat -c '%d:%i' .",
        (ev) => {
          if (ev.chunk) capturedOut += ev.chunk;
          if ("exitCode" in ev) resolveDone();
        },
        "proj-pin",
        {},
        pinReal,
        { dev: pinBefore.dev, ino: pinBefore.ino },
        () => {
          // Swap the directory on disk right after openSync + fstatSync and right before spawn()!
          renameSync(pinReal, pinAside);
          mkdirSync(pinReal);
          pinAfter = lstatSync(pinReal);
        },
      );
      await done;
      expect(pinAfter).toBeDefined();
      expect(`${pinAfter!.dev}:${pinAfter!.ino}`).not.toBe(`${pinBefore.dev}:${pinBefore.ino}`);
      expect(capturedOut.trim()).toBe(`${pinBefore.dev}:${pinBefore.ino}`);

      // Swap-and-restore DURING production `miseEnv`: exercise the REAL `miseEnv` with a stand-in `mise`
      // executable that records its exact argv and cwd inode while the directory on disk is swapped!
      const envPinDir = join(outsideDir, "env-pin-dir");
      const envPinAside = join(outsideDir, "env-pin-dir-original");
      const envPinSwapped = join(outsideDir, "env-pin-dir-swapped");
      const fakeBinDir = join(outsideDir, "fake-mise-bin");
      await mkdir(envPinDir);
      await mkdir(fakeBinDir);
      const fakeMisePath = join(fakeBinDir, "mise");
      await writeFile(
        fakeMisePath,
        [
          "#!/bin/sh",
          'INODE=$(stat -c "%d:%i" .)',
          'ARGS="$*"',
          'printf \'{"FAKE_MISE_INODE":"%s","FAKE_MISE_ARGS":"%s"}\' "$INODE" "$ARGS"',
          "",
        ].join("\n"),
      );
      await chmod(fakeMisePath, 0o755);
      const envPinReal = await realpath(envPinDir);
      const envBefore = lstatSync(envPinReal);
      let cmdOut = "";
      let resolveEnvDone!: () => void;
      const envCmdDone = new Promise<void>((resolve) => {
        resolveEnvDone = resolve;
      });
      const prevPath = process.env["PATH"] ?? "";
      process.env["PATH"] = `${fakeBinDir}:${prevPath}`;
      try {
        await executeVerifiedRun({
          resolveDir: async () => envPinReal,
          expectedDir: envPinReal,
          expectedIdentity: { dev: envBefore.dev, ino: envBefore.ino },
          liveUiPauseEpoch: 1,
          getPauseEpoch: () => 1,
          getEnv: async (dir, verified) => {
            expect(verified?.pinnedFdPath).toMatch(/^\/proc\/self\/fd\/\d+$/);
            // Swap the directory on disk BEFORE calling production `miseEnv`, then restore after it finishes!
            renameSync(envPinReal, envPinAside);
            mkdirSync(envPinReal);
            try {
              return await miseEnv(dir, verified);
            } finally {
              renameSync(envPinReal, envPinSwapped);
              renameSync(envPinAside, envPinReal);
            }
          },
          start: (dir, env, boundIdentity, pinnedFd) =>
            tools.runCommand(
              dir,
              'printf \'%s|%s|%s\' "$FAKE_MISE_ARGS" "$FAKE_MISE_INODE" "$(stat -c \'%d:%i\' .)"',
              (ev) => {
                if (ev.chunk) cmdOut += ev.chunk;
                if ("exitCode" in ev) resolveEnvDone();
              },
              "proj-env-pin",
              env,
              envPinReal,
              boundIdentity,
              undefined,
              pinnedFd,
            ),
        });
      } finally {
        process.env["PATH"] = prevPath;
      }
      await envCmdDone;
      expect(cmdOut.trim()).toBe(`env --json|${envBefore.dev}:${envBefore.ino}|${envBefore.dev}:${envBefore.ino}`);
    }

    // Cross-platform verification specs for macOS and Windows close the spawn-time TOCTOU window too.
    const darwinSpec = tools.buildVerifiedChildSpec("darwin", {
      command: "echo ok",
      cwd: "/tmp/proj",
      shell: "/bin/zsh",
      nodeExecPath: process.execPath,
      baseEnv: {},
      projectEnv: {},
      verifiedIdentity: { dev: 11, ino: 22 },
    });
    expect(darwinSpec.file).toBe("/bin/sh");
    expect(darwinSpec.args[1]).toContain('/usr/bin/stat -f "%d:%i" .');
    expect(darwinSpec.args[1]).toContain('exec "$2" -lc "$3"');
    expect(darwinSpec.args[3]).toBe("11:22");

    const winUnverifiedSpec = tools.buildVerifiedChildSpec("win32", {
      command: "echo ok",
      cwd: "C:\\proj",
      shell: "cmd.exe",
      nodeExecPath: process.execPath,
      baseEnv: { SystemRoot: "C:\\Windows" },
      projectEnv: {},
    });
    expect(winUnverifiedSpec.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(tools.WINDOWS_VERIFIED_RUN_SCRIPT).toContain("System32\\\\cmd.exe");
    expect(tools.WINDOWS_VERIFIED_RUN_SCRIPT).not.toContain('spawnSync("cmd.exe"');

    const winSpec = tools.buildVerifiedChildSpec("win32", {
      command: "-should-not-run",
      cwd: "C:\\proj",
      shell: "cmd.exe",
      nodeExecPath: process.execPath,
      baseEnv: {},
      projectEnv: {},
      verifiedIdentity: { dev: -1, ino: -1 },
    });
    expect(winSpec.file).toBe(process.execPath);
    expect(winSpec.env["ELECTRON_RUN_AS_NODE"]).toBe("1");
    // Execute the Windows verification spec live with a mismatched (dev, ino) and a leading-dash command:
    // it must refuse with exit code 126 (never exit 9 on option parsing and never run cmd.exe).
    await expect(
      execFileAsync(winSpec.file, winSpec.args, {
        cwd: realWorkspace,
        env: { ...process.env, ...winSpec.env },
      }),
    ).rejects.toMatchObject({ code: 126 });

    // Corrupting state.json after an explicit Pause must NOT fall back to `.bak`'s `suspended: false` and unpause!
    // A fast disk-driven pause+resume cycle inside the 250ms debounce must still bump pauseEpoch().
    // And starting from a paused `.bak` must NOT lock out a later valid disk Resume.
    const pauseRoot = await mkdtemp(join(tmpdir(), "klein-live-ui-pause-corrupt-"));
    try {
      const pauseHost = new LiveUiHost({ root: pauseRoot, mcpScript: join(pauseRoot, "ui-mcp.mjs") });
      await pauseHost.start();
      await pauseHost.upsert({ id: "keep-me", kind: "style", tokens: { "--column": "800px" } });
      const epochBeforeFastCycle = pauseHost.pauseEpoch();
      expect(epochBeforeFastCycle).not.toBeNull();
      const sKeep = pauseHost.snapshot().surfaces[0]!;
      // Fast external Pause -> Resume only 40ms apart (well inside the 250ms debounce window!):
      // Pause MUST take effect immediately (pauseEpoch() === null BEFORE the 250ms debounce!),
      // and resuming afterward must still produce a strictly greater pauseEpoch().
      await writeFile(join(pauseRoot, "state.json"), JSON.stringify({ version: 1, suspended: true, surfaces: [sKeep] }, null, 2));
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(pauseHost.pauseEpoch()).toBeNull();
      await writeFile(join(pauseRoot, "state.json"), JSON.stringify({ version: 1, suspended: false, surfaces: [sKeep] }, null, 2));
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(pauseHost.snapshot().suspended).toBe(false);
      expect(pauseHost.pauseEpoch()).toBeGreaterThan(epochBeforeFastCycle!);

      // Explicit Pause backs up previous `suspended: false` to `.bak`; corrupting `state.json` after must keep Pause!
      await pauseHost.setSuspended(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await writeFile(join(pauseRoot, "state.json"), "{corrupt-after-pause");
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(pauseHost.snapshot().suspended).toBe(true);
      expect(pauseHost.pauseEpoch()).toBeNull();
      await pauseHost.close();

      // Starting fresh from a corrupt state.json + paused `.bak` must recover Pause WITHOUT locking out a later repaired Resume!
      await writeFile(join(pauseRoot, "state.json.bak"), JSON.stringify({ version: 1, suspended: true, surfaces: [sKeep] }, null, 2));
      await writeFile(join(pauseRoot, "state.json"), "{corrupt-startup");
      const startupBakHost = new LiveUiHost({ root: pauseRoot, mcpScript: join(pauseRoot, "ui-mcp.mjs") });
      await startupBakHost.start();
      expect(startupBakHost.snapshot().suspended).toBe(true);
      await writeFile(join(pauseRoot, "state.json"), JSON.stringify({ version: 1, suspended: false, surfaces: [sKeep] }, null, 2));
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(startupBakHost.snapshot().suspended).toBe(false);
      await startupBakHost.close();
    } finally {
      await rm(pauseRoot, { recursive: true, force: true });
    }

    // Corrupting state.json (syntax error, structurally invalid JSON, array with invalid surface entries,
    // mistyped persisted fields like `enabled: "false"`, OR malformed nested modal/widget fields like `content: null` or `stats: null`)
    // must fall back to .bak AND never overwrite .bak!
    const validSample = validateSurface({ id: "sample-style", kind: "style", tokens: { "--column": "800px" } });
    const validModal = validateSurface({ id: "sample-modal", kind: "modal", title: "M", body: "Hi" });
    const validWidget = validateSurface({
      id: "sample-widget",
      kind: "widget",
      slot: "floating",
      title: "W",
      stats: [{ label: "A", value: "1" }],
    });
    for (const badJson of [
      "{corrupt-json!!!",
      "{}",
      "[]",
      JSON.stringify({ version: 1, suspended: false, surfaces: "not-an-array" }),
      JSON.stringify({ version: 1, suspended: false, surfaces: [{ broken: true }] }),
      JSON.stringify({ version: 1, suspended: false, surfaces: [{ ...validSample, enabled: "false" }] }),
      JSON.stringify({ version: 1, suspended: false, surfaces: [{ ...validModal, content: null }] }),
      JSON.stringify({ version: 1, suspended: false, surfaces: [{ ...validWidget, content: { kind: "structured", stats: null } }] }),
      JSON.stringify({
        version: 1,
        suspended: false,
        surfaces: [{ ...validWidget, content: { kind: "structured", items: [{ id: "i1", label: "X", detail: 123 }] } }],
      }),
    ]) {
      const goodBakBefore = await readFile(join(root, "state.json.bak"), "utf8");
      await writeFile(join(root, "state.json"), badJson);
      const recoverHost = new LiveUiHost({ root, mcpScript: join(root, "ui-mcp.mjs") });
      await recoverHost.start();
      expect(recoverHost.snapshot().surfaces.length, badJson).toBeGreaterThan(0);
      await recoverHost.upsert({ id: "after-corrupt", kind: "style", tokens: { "--column": "880px" } });
      expect(await readFile(join(root, "state.json.bak"), "utf8"), badJson).toBe(goodBakBefore);
      expect(recoverHost.snapshot().surfaces.some((s) => s.id === "after-corrupt"), badJson).toBe(true);
      await recoverHost.close();
    }

    // Strict idempotency on disk reload: surfaces with string-form select options having surrounding spaces
    // or labels/tags/prompts truncating right after whitespace MUST survive reload without falling back to `.bak`!
    const roundTripRoot = await mkdtemp(join(tmpdir(), "klein-live-ui-idempotent-"));
    try {
      const rtHost = new LiveUiHost({ root: roundTripRoot, mcpScript: join(roundTripRoot, "ui-mcp.mjs") });
      await rtHost.start();
      await rtHost.upsert({ id: "baseline", kind: "style", tokens: { "--column": "800px" } });
      await rtHost.upsert({
        id: "spaced-modal",
        kind: "modal",
        title: `${"m".repeat(99)} tail`,
        fields: [{ id: "choice", label: "Pick", type: "select", options: ["alpha", "  beta  "], defaultValue: "  beta  " }],
      });
      await rtHost.upsert({
        id: "truncated-btn",
        kind: "button",
        slot: "toolbar",
        label: `${"a".repeat(47)} b`,
        tags: [`${"t".repeat(31)} z`],
        action: { type: "send-prompt", prompt: `${"p".repeat(15_999)} q` },
      });
      const beforeReload = rtHost.snapshot().surfaces;
      const modalBefore = beforeReload.find((s) => s.id === "spaced-modal");
      expect(modalBefore?.kind === "modal" && modalBefore.content.kind === "structured" && modalBefore.content.fields?.[0]?.defaultValue).toBe(
        "beta",
      );
      await rtHost.close();

      const reloaded = new LiveUiHost({ root: roundTripRoot, mcpScript: join(roundTripRoot, "ui-mcp.mjs") });
      await reloaded.start();
      expect(reloaded.snapshot().surfaces).toEqual(beforeReload);
      expect(reloaded.snapshot().surfaces.map((s) => s.id).sort()).toEqual(["baseline", "spaced-modal", "truncated-btn"]);
      await reloaded.close();
    } finally {
      await rm(roundTripRoot, { recursive: true, force: true });
    }

    // Replacing state.json OR state.json.bak with a POSIX FIFO (named pipe) with NO peer must NEVER block startup, watcher, or Pause!
    if (process.platform !== "win32") {
      const fifoRoot = await mkdtemp(join(tmpdir(), "klein-live-ui-fifo-"));
      try {
        const fifoHost = new LiveUiHost({ root: fifoRoot, mcpScript: join(fifoRoot, "ui-mcp.mjs") });
        await fifoHost.start();
        await fifoHost.upsert({ id: "pre-fifo", kind: "style", tokens: { "--column": "800px" } });
        const statePath = join(fifoRoot, "state.json");
        const bakPath = join(fifoRoot, "state.json.bak");
        // FIFO at state.json.bak with a valid state.json must NOT block backup writes during Pause!
        await rm(bakPath, { force: true });
        await execFileAsync("mkfifo", [bakPath]);
        const tBak = performance.now();
        await fifoHost.setSuspended(true);
        expect(performance.now() - tBak).toBeLessThan(1000);
        expect(fifoHost.snapshot().suspended).toBe(true);
        await fifoHost.setSuspended(false);

        // FIFO at state.json with no writer must NOT block Pause!
        // Replace atomically. Removing state.json first lets the watcher
        // restore the backup between unlink and mkfifo on a busy runner.
        await execFileAsync("mkfifo", [statePath + ".pipe"]);
        await rename(statePath + ".pipe", statePath);
        const t0 = performance.now();
        await fifoHost.setSuspended(true);
        expect(performance.now() - t0).toBeLessThan(1000);
        expect(fifoHost.snapshot().suspended).toBe(true);
        await fifoHost.close();

        // Startup against a FIFO state.json with no writer must also return immediately without hanging.
        await rm(statePath, { force: true });
        await execFileAsync("mkfifo", [statePath]);
        const fifoStartup = new LiveUiHost({ root: fifoRoot, mcpScript: join(fifoRoot, "ui-mcp.mjs") });
        const t1 = performance.now();
        await fifoStartup.start();
        expect(performance.now() - t1).toBeLessThan(1000);
        await fifoStartup.close();
      } finally {
        await rm(fifoRoot, { recursive: true, force: true });
      }
    }

    // Committing a snapshot that would exceed the 8 MiB reload cap must be rejected BEFORE write and rolled back,
    // so committed state.json always reloads cleanly without falling back to `.bak`.
    const capRoot = await mkdtemp(join(tmpdir(), "klein-live-ui-size-cap-"));
    try {
      const capHost = new LiveUiHost({ root: capRoot, mcpScript: join(capRoot, "ui-mcp.mjs") });
      await capHost.start();
      const bigHtml = `<div>${"x".repeat(500_000)}</div>`;
      let rejected = false;
      for (let i = 0; i < 18; i += 1) {
        try {
          await capHost.upsert({ id: `big-${i}`, kind: "widget", slot: "floating", title: `Big ${i}`, html: bigHtml });
        } catch (err) {
          expect(String(err)).toMatch(/8 MiB|storage limit/i);
          rejected = true;
          break;
        }
      }
      expect(rejected).toBe(true);
      const countBeforeReload = capHost.snapshot().surfaces.length;
      expect(countBeforeReload).toBeGreaterThan(0);
      await capHost.close();

      const reloadedCap = new LiveUiHost({ root: capRoot, mcpScript: join(capRoot, "ui-mcp.mjs") });
      await reloadedCap.start();
      expect(reloadedCap.snapshot().surfaces).toHaveLength(countBeforeReload);
      await reloadedCap.close();
    } finally {
      await rm(capRoot, { recursive: true, force: true });
    }

    // Commit-time conflict when state.json was initially missing (#lastDiskRaw === null):
    // if an external editor writes a valid state.json while our save is staging, the save must abort rather than overwrite it!
    const freshRoot = await mkdtemp(join(tmpdir(), "klein-live-ui-conflict-"));
    try {
      const conflictHost = new LiveUiHost({ root: freshRoot, mcpScript: join(freshRoot, "ui-mcp.mjs") });
      await conflictHost.start();
      const externalSurface = validateSurface({ id: "external-arrived-late", kind: "style", tokens: { "--column": "910px" } });
      const externalPayload = JSON.stringify({ version: 1, suspended: false, surfaces: [externalSurface] }, null, 2);
      let injected = false;
      let checkCount = 0;
      await expect(
        conflictHost.upsert({ id: "late-writer", kind: "style", tokens: { "--column": "780px" } }, undefined, undefined, () => {
          checkCount += 1;
          // Inject the external valid state.json synchronously right before the conflict check in #enqueueSave!
          if (!injected && checkCount >= 6) {
            injected = true;
            writeFileSync(join(freshRoot, "state.json"), externalPayload);
          }
        }),
      ).rejects.toThrow(/modified externally/i);
      expect(await readFile(join(freshRoot, "state.json"), "utf8")).toBe(externalPayload);
      expect(conflictHost.snapshot().surfaces.some((s) => s.id === "late-writer")).toBe(false);
      await conflictHost.close();
    } finally {
      await rm(freshRoot, { recursive: true, force: true });
    }
  });

  it("isolates per-surface state across replacement, restores on undo, handles concurrent writes, and caps undo history", async () => {
    const { surface: originalNotes } = await host.upsert({ id: "notes", kind: "widget", slot: "floating", title: "Notes", html: "<div>1</div>" });
    // Concurrent writes should serialize atomically without corrupting JSON.
    await Promise.all([
      host.setSurfaceState("notes", { text: "first" }, originalNotes.createdAt),
      host.setSurfaceState("notes", { text: "second" }, originalNotes.createdAt),
      host.setSurfaceState("notes", { text: "Study linear algebra" }, originalNotes.createdAt),
    ]);
    expect(await host.surfaceState("notes", originalNotes.createdAt)).toEqual({ text: "Study linear algebra" });

    // Removing and immediately recreating with a frozen clock (exact same millisecond)
    // must still produce a distinct createdAt so old widget state is never leaked.
    const spyNow = vi.spyOn(Date, "now").mockReturnValue(originalNotes.createdAt);
    try {
      await host.remove("notes");
      const { surface: freshNotes } = await host.upsert({ id: "  notes  ", kind: "widget", slot: "floating", title: "Fresh", html: "<div>2</div>" });
      expect(freshNotes.id).toBe("notes");
      expect(freshNotes.createdAt).toBeGreaterThan(originalNotes.createdAt);
      expect(await host.surfaceState("notes", freshNotes.createdAt)).toBeNull();
      expect(await host.surfaceState("notes", originalNotes.createdAt)).toBeNull();
      await host.setSurfaceState("notes", { text: "stale overwrite" }, originalNotes.createdAt);
      expect(await host.surfaceState("notes", freshNotes.createdAt)).toBeNull();

      // Updating the same surface with surrounding whitespace must NOT create a duplicate entry.
      await host.upsert({ id: "  notes ", kind: "widget", slot: "floating", title: "Fresh 2", html: "<div>3</div>" });
      expect(host.snapshot().surfaces.filter((s) => s.id === "notes")).toHaveLength(1);
    } finally {
      spyNow.mockRestore();
    }

    // Undoing back to the original surface restores its original createdAt and saved state.
    await host.undo();
    await host.undo();
    await host.undo();
    expect(await host.surfaceState("notes")).toEqual({ text: "Study linear algebra" });

    // Fill undo buffer to max, then simulate a failed save: rollback must preserve exact full buffer.
    for (let i = 0; i < UI_MAX_HISTORY + 5; i += 1) {
      await host.upsert({ id: "counter-style", kind: "style", name: `Step ${i}`, tokens: { "--column": `${700 + i}px` } });
    }
    expect(host.snapshot().undoCount).toBe(UI_MAX_HISTORY);
    const beforeFailName = host.snapshot().surfaces.find((s) => s.id === "counter-style")?.name;
    blockedWrite.prefix = join(root, ".state.json.tmp-");
    await expect(
      host.upsert({ id: "counter-style", kind: "style", name: "Should Rollback", tokens: { "--column": "999px" } }),
    ).rejects.toMatchObject({ code: "EACCES" });
    blockedWrite.prefix = "";
    expect(host.snapshot().surfaces.find((s) => s.id === "counter-style")?.name).toBe(beforeFailName);
    expect(host.snapshot().undoCount).toBe(UI_MAX_HISTORY);
    // Undoing once should revert to the step right before `beforeFailName`, not `beforeFailName` itself.
    await host.undo();
    expect(host.snapshot().surfaces.find((s) => s.id === "counter-style")?.name).not.toBe(beforeFailName);
  });

  it("resolves klein-ui:// URLs safely and injects bridge into all valid HTML documents", () => {
    expect(resolveUiUrl(`${UI_SCHEME}://surface/focus-pomodoro-modal?v=3`)).toEqual({
      kind: "surface",
      id: "focus-pomodoro-modal",
    });
    expect(resolveUiUrl(`${UI_SCHEME}://assets/fonts/geist-latin.woff2`)).toEqual({
      kind: "font",
      name: "geist-latin.woff2",
    });
    expect(resolveUiUrl(`${UI_SCHEME}://surface/../etc/passwd`)).toBeNull();
    expect(resolveUiUrl(`${UI_SCHEME}://surface/%E0%A4%A`)).toBeNull();
    expect(resolveUiUrl(`https://example.com/surface/foo`)).toBeNull();

    const fragDoc = uiDocument(`<div id="app">Hi</div>`);
    expect(fragDoc).toContain("klein-ui-fragment");
    expect(fragDoc).toContain("window.klein = Object.freeze");

    // Doctype-only document omitting optional <html> and <head> tags must still get the bridge.
    const minimalDoc = uiDocument(`<!doctype html><div>Minimal</div>`);
    expect(minimalDoc).toContain("window.klein = Object.freeze");
    expect(minimalDoc).toContain("<div>Minimal</div>");

    // Leading comments (even 100 consecutive comments!) must run in O(N) without exponential regex backtracking.
    const manyComments = `${"<!-- c --> ".repeat(100)}<div>Fast Fragment</div>`;
    const t0 = performance.now();
    const fastDoc = uiDocument(manyComments);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(fastDoc).toContain("klein-ui-fragment");
    expect(fastDoc).toContain("<div>Fast Fragment</div>");

    // Leading comments containing a fake `<head>` tag must not trap the bridge inside a comment.
    const commentedDoc = uiDocument(`<!doctype html><!-- <head> --><html><head><title>Real</title></head><body>Hi</body></html>`);
    expect(commentedDoc).toContain("<!-- <head> -->");
    expect(commentedDoc.indexOf("window.klein = Object.freeze")).toBeGreaterThan(commentedDoc.indexOf("<!-- <head> -->"));
    expect(commentedDoc.indexOf("window.klein = Object.freeze")).toBeLessThan(commentedDoc.indexOf("<title>Real</title>"));

    // An opening tag whose quoted attribute contains `>` must not be split in half.
    const quotedGtDoc = uiDocument(`<!doctype html><html data-expr="a > b"><head data-x="1 > 0"><title>OK</title></head><body>Hi</body></html>`);
    expect(quotedGtDoc).toContain(`<html data-expr="a > b"><head data-x="1 > 0"><meta charset="utf-8">`);
    expect(quotedGtDoc).toContain(`<title>OK</title>`);

    expect(UI_FRAME_CSP).toContain("default-src 'none'");
    expect(UI_FRAME_CSP).toContain(`font-src data: ${UI_SCHEME}:`);
  });
});
