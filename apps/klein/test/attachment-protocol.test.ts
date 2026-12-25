import { join, resolve, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ protocol: {}, shell: {} }));

const { attachmentUrl, resolveAttachmentUrl } = await import("../src/main/attachment-protocol.js");

const root = resolve("/data/klein/attachments");

describe("attachment URLs", () => {
  it("round-trips a file inside the attachments directory", () => {
    const path = join(root, "chat-1", "a b.png");
    const url = attachmentUrl(root, path);
    expect(url).toBe("klein-attachment://files/chat-1/a%20b.png");
    expect(resolveAttachmentUrl(root, url)).toBe(path);
  });

  it("gives no URL for files outside the directory", () => {
    expect(attachmentUrl(root, "/etc/passwd")).toBe("");
    expect(attachmentUrl(root, join(root, "..", "workspace.json"))).toBe("");
    expect(attachmentUrl(root, root)).toBe("");
  });

  it.each([
    ["wrong scheme", "file:///data/klein/attachments/chat-1/x.png"],
    ["wrong host", "klein-attachment://other/chat-1/x.png"],
    ["encoded traversal", "klein-attachment://files/chat-1/%2e%2e%2f%2e%2e%2fsecret.png"],
    ["encoded slash", "klein-attachment://files/..%2F..%2Fetc%2Fpasswd.png"],
    ["encoded backslash", "klein-attachment://files/chat-1/..%5C..%5Cx.png"],
    ["NUL byte", "klein-attachment://files/chat-1/x%00.png"],
    ["query string", "klein-attachment://files/chat-1/x.png?y=1"],
    ["not an image", "klein-attachment://files/chat-1/notes.txt"],
    ["svg (script-capable)", "klein-attachment://files/chat-1/x.svg"],
    ["the directory itself", "klein-attachment://files/"],
    ["malformed escape", "klein-attachment://files/chat-1/%E0%A4%A.png"],
    ["garbage", "not a url"],
  ])("rejects %s", (_label, url) => {
    expect(resolveAttachmentUrl(root, url)).toBeNull();
  });

  it("keeps dot segments the URL parser collapses inside the directory", () => {
    const resolved = resolveAttachmentUrl(root, "klein-attachment://files/chat-1/../../../x.png");
    expect(resolved === null || resolved.startsWith(`${root}${sep}`)).toBe(true);
  });
});
