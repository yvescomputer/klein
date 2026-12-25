import { describe, expect, it } from "vitest";
import { allowedMode, isSecureServerUrl, normalizeHiddenModels, normalizePinnedModels, parseConnectLink } from "../src/shared/ipc.js";

describe("allowedMode", () => {
  it("keeps the wanted mode where it's allowed, else steps down, else takes the least permissive one", () => {
    expect(allowedMode(undefined, "full-auto")).toBe("full-auto");
    expect(allowedMode(["ask", "full-auto"], "full-auto")).toBe("full-auto");
    expect(allowedMode(["read-only", "ask", "accept-edits"], "full-auto")).toBe("accept-edits");
    expect(allowedMode(["read-only", "full-auto"], "accept-edits")).toBe("read-only");
    expect(allowedMode(["accept-edits", "full-auto"], "read-only")).toBe("accept-edits");
    expect(allowedMode(["accept-edits", "full-auto"], "ask")).toBe("accept-edits");
  });
});

describe("normalizePinnedModels", () => {
  it("keeps agents' ids in order and drops repeats and anything else", () => {
    expect(normalizePinnedModels([
      { provider: "codex", model: " gpt-6.1-sol " }, { provider: "claude", model: "opus" }, { provider: "codex", model: "gpt-6.1-sol" },
      { provider: "nope", model: "x" }, { provider: "toString", model: "x" }, { provider: "pi", model: "" }, null, "claude",
    ])).toEqual([{ provider: "codex", model: "gpt-6.1-sol" }, { provider: "claude", model: "opus" }]);
    expect(normalizePinnedModels({ claude: ["opus"] })).toEqual([]);
  });
});

describe("normalizeHiddenModels", () => {
  it("keeps each agent's ids and drops anything else", () => {
    expect(normalizeHiddenModels({
      codex: [" gpt-6.1-sol ", "gpt-6.1-sol", "", 4, "x".repeat(301)],
      claude: [],
      nope: ["opus"],
    })).toEqual({ codex: ["gpt-6.1-sol"] });
    expect(normalizeHiddenModels(null)).toEqual({});
    expect(normalizeHiddenModels({ pi: "not-a-list" })).toEqual({});
  });
});

describe("isSecureServerUrl", () => {
  it("reads wss:// and https:// in any case as secure", () => {
    expect(isSecureServerUrl(" WSS://host:12199")).toBe(true);
    expect(isSecureServerUrl("https://host")).toBe(true);
    expect(isSecureServerUrl("ws://host")).toBe(false);
    expect(isSecureServerUrl("100.91.1.2")).toBe(false);
  });
});

describe("parseConnectLink", () => {
  it("splits a klein serve pairing link into the form's fields", () => {
    const link = `klein://connect?${new URLSearchParams({
      url: "wss://10.0.0.5:12199/ws",
      token: "t0k+n",
      name: "devbox",
      fp: "ab".repeat(32),
    }).toString()}`;
    expect(parseConnectLink(link)).toEqual({
      url: "wss://10.0.0.5:12199/ws",
      token: "t0k+n",
      name: "devbox",
      fingerprint: "ab".repeat(32),
    });
  });

  it("ignores anything else", () => {
    expect(parseConnectLink("wss://10.0.0.5:12199")).toBeUndefined();
    expect(parseConnectLink("klein://connect?url=wss://x")).toBeUndefined();
  });
});
