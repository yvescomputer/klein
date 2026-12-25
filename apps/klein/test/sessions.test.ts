import { afterEach, describe, expect, it, vi } from "vitest";
import { withDeadline } from "../src/main/deadline.js";
import { sessionGone } from "../src/shared/sessions.js";

describe("sessionGone", () => {
  it("knows the errors agents give for a session they no longer have", () => {
    // Claude Code, once it has cleaned the session up (as its stream reports it).
    expect(
      sessionGone(
        "Claude Code process exited with code 1. stderr: No conversation found with session ID: 0199a000-0000-4000-8000-000000000000",
      ),
    ).toBe(true);
    // Codex, from thread/resume.
    expect(sessionGone("no rollout found for thread id 0199a000-0000-7000-8000-000000000000")).toBe(true);
  });

  it("leaves other failures alone", () => {
    expect(sessionGone("Claude Code process exited with code 1. stderr: Invalid API key")).toBe(false);
    expect(sessionGone("spawn /usr/bin/claude ENOENT")).toBe(false);
  });
});

describe("withDeadline", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes through what settles in time", async () => {
    await expect(withDeadline(Promise.resolve("session"), 1000, "too slow")).resolves.toBe("session");
    await expect(withDeadline(Promise.reject(new Error("no agent")), 1000, "too slow")).rejects.toThrow("no agent");
  });

  it("gives up once the time is out, and hands a late arrival over to be closed", async () => {
    vi.useFakeTimers();
    let arrive: (value: string) => void = () => undefined;
    const late = vi.fn();
    const started = withDeadline(new Promise<string>((resolve) => (arrive = resolve)), 1000, "too slow", late);
    const settled = expect(started).rejects.toThrow("too slow");
    await vi.advanceTimersByTimeAsync(1000);
    await settled;
    expect(late).not.toHaveBeenCalled();

    arrive("session");
    await vi.runAllTimersAsync();
    expect(late).toHaveBeenCalledWith("session");
  });
});
