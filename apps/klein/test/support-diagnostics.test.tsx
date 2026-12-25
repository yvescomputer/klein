// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { supportReport, SupportDiagnostics } from "../src/renderer/support-diagnostics.js";
import type { AboutInfo } from "../src/shared/ipc.js";
import { issueDraftUrl } from "../src/shared/support.js";

const about = {
  version: "1.0.0-next.8",
  electron: "37.1.2",
  update: { state: "error", error: "private prompt", note: "private path", url: "https://private.test/token" },
  prompt: "private prompt",
} as const;

it.each([["darwin", "macOS"], ["linux", "Linux"], ["win32", "Windows"]])("builds an editable GitHub draft for %s", (platform, label) => {
  const url = new URL(issueDraftUrl(about.version, platform));
  expect(url.origin + url.pathname).toBe("https://github.com/yvescomputer/klein/issues/new");
  expect([...url.searchParams.keys()]).toEqual(["title", "body"]);
  expect(url.searchParams.get("title")).toBe(`[${label}] `);
  const body = url.searchParams.get("body");
  expect(body).toContain(`1.0.0-next.8 on ${label}`);
  expect(body).toContain("### Where did it happen?");
  expect(body).toContain("### Steps to reproduce\n\n1. ");
  expect(body).toContain("### What did you expect?");
  expect(body).toContain("### What happened instead?");
});

it("excludes malformed version strings and platform values from the issue URL", () => {
  const draft = issueDraftUrl("0.1.0+secret&labels=bug", "/Users/example/path");
  expect(draft).toBe(issueDraftUrl("unknown", "unknown"));
});

it("builds a fixed summary without errors, URLs or prompt text, even when fields are malformed", () => {
  expect(supportReport(about, "linux")).toBe("Klein 1.0.0-next.8\nElectron 37.1.2\nPlatform: Linux\nUpdate: error");
  expect(supportReport({
    version: "1.0.0+private",
    electron: "private",
    update: { state: "private" },
  } as unknown as AboutInfo)).not.toContain("private");
});

it("copies only the visible preview after a click", async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("klein", { about: async () => about });
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<SupportDiagnostics platform="darwin" />));
    expect(copy).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")?.value).toBe(supportReport(about, "darwin"));
    await act(async () => host.querySelector("button")!.click());
    expect(copy).toHaveBeenCalledWith(supportReport(about, "darwin"));
    expect(host.textContent).toContain("Copied to clipboard");
    copy.mockRejectedValueOnce(new Error("private prompt"));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("copy it manually");
    expect(host.textContent).not.toContain("private");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps raw crash messages and stacks out of copied reports", async () => {
  const { CrashNotice } = await import("../src/renderer/error-boundary.js");
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    const error = new TypeError("private echo");
    error.stack = "/Users/private/project.ts";
    await act(async () => root.render(<CrashNotice title="Chat failed" error={error} onRetry={() => undefined} />));
    expect(host.textContent).toContain("private echo");
    await act(async () => host.querySelectorAll("button")[1]!.click());
    expect(copy).toHaveBeenCalledWith("Chat failed (TypeError)");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
