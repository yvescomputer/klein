import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolResult } from "@klein-kit/computer";
import { isSiteTool, shownSite, siteResultLine, type SiteQuestion } from "../src/shared/sites.js";
import {
  deriveSiteKey,
  generatePassword,
  newSalt,
  openPage,
  readSealedPage,
  sealPage,
  unlockPage,
} from "../src/main/site-crypto.js";
import {
  cloudflareHost,
  githubHost,
  SiteSetupError,
  tailscaleHost,
  type HostAdapter,
  type RunOptions,
  type RunResult,
} from "../src/main/site-hosts.js";
import { newSiteId, SitesHost, type AskUser, type SecretBox } from "../src/main/sites.js";
import { SiteServer, siteRequest } from "../src/main/site-server.js";
import { SiteService, systemdUnit } from "../src/main/site-service.js";
import { turnVisualizations } from "../src/renderer/visualizations.js";
import { addSiteQuestion } from "../src/renderer/sites.js";
import type { TimelineRow } from "../src/renderer/workgroups.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const text = (result: ToolResult) => result.content.map((part) => ("text" in part ? part.text : "")).join("");

/** What a browser does with an unlock page: WebCrypto's PBKDF2 and AES-GCM, as the page's script calls them. */
async function browserOpen(html: string, password: string): Promise<string> {
  const sealed = readSealedPage(html)!;
  const bytes = (b64: string) => Uint8Array.from(Buffer.from(b64, "base64"));
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  const raw = await subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(sealed.salt), iterations: sealed.iterations }, base, 256);
  const key = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  return new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv: bytes(sealed.iv) }, key, bytes(sealed.data)));
}

describe("site encryption", () => {
  it("seals a page that the browser's WebCrypto opens with the password, and nothing else", async () => {
    const key = await deriveSiteKey("correct horse", newSalt(), 1000);
    const page = unlockPage(sealPage("notes-abc123", key, "<h1>Secret notes</h1>"));
    expect(page).not.toContain("Secret notes");
    expect(page).toContain('name="robots" content="noindex, nofollow"');
    expect(await browserOpen(page, "correct horse")).toBe("<h1>Secret notes</h1>");
    await expect(browserOpen(page, "wrong horse")).rejects.toThrow();
    expect(openPage(readSealedPage(page)!, key.key)).toBe("<h1>Secret notes</h1>");
  });

  it("keeps a page's own </script> from closing the payload", async () => {
    const key = await deriveSiteKey("pw", newSalt(), 1000);
    const page = unlockPage({ ...sealPage("x-abc123", key, "a"), site: "</script><script>alert(1)</script>" });
    expect(page.match(/<\/script>/g)).toHaveLength(2);
  });

  it("uses a fresh IV per page and 600k iterations by default", async () => {
    const key = await deriveSiteKey("pw", newSalt());
    expect(key.iterations).toBe(600_000);
    const a = sealPage("s-abc123", key, "same");
    const b = sealPage("s-abc123", key, "same");
    expect(a.iv).not.toBe(b.iv);
    expect(a.data).not.toBe(b.data);
  });

  it("makes up readable passwords", () => {
    const password = generatePassword();
    expect(password).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    expect(password).not.toMatch(/[01ilo]/);
    expect(generatePassword()).not.toBe(password);
  });
});

describe("site results", () => {
  it("names the site in the result, and the chat finds it", () => {
    const line = siteResultLine({ id: "rain-3f9a1c", title: "Rain", host: "cloudflare", access: "password", url: "https://rain-3f9a1c.pages.dev/", updated: false });
    expect(shownSite(`Published\n${line}\n`)).toEqual({ id: "rain-3f9a1c", title: "Rain", host: "cloudflare", access: "password", url: "https://rain-3f9a1c.pages.dev/", updated: false });
    expect(shownSite("klein-site: {\"id\":\"x\"}")).toBeUndefined();
    expect(shownSite(siteResultLine({ id: "rain-3f9a1c", title: "R", host: "github", access: "public", url: "javascript:alert(1)", updated: false }))).toBeUndefined();
    expect(isSiteTool("mcp__klein-sites__publish_site")).toBe(true);
    expect(isSiteTool("klein-sites/publish_site")).toBe(true);
    expect(isSiteTool("mcp__klein-sites__list_sites")).toBe(false);
  });

  it("draws one card per site under the reply, the latest version", () => {
    const tool = (toolId: string, output: string) => ({
      kind: "tool" as const,
      id: toolId,
      toolId,
      name: "mcp__klein-sites__publish_site",
      toolKind: "mcp" as const,
      input: { title: "Rain" },
      output,
      status: "success" as const,
    });
    const site = { id: "rain-3f9a1c", title: "Rain", host: "tailnet" as const, access: "public" as const, url: "https://box.ts.net:8444/rain-3f9a1c/", updated: false };
    const rows: TimelineRow[] = [
      { kind: "group", id: "g", entries: [tool("a", siteResultLine(site)), tool("b", siteResultLine({ ...site, title: "Rain 2", updated: true }))] },
    ];
    const shown = turnVisualizations(rows);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.site).toMatchObject({ title: "Rain 2", updated: true });
  });

  it("puts Klein's question in the chat as a question card carrying what would be published", () => {
    const question: SiteQuestion = {
      id: "q1",
      chatId: "chat-1",
      title: "Publish “X”?",
      detail: "site · 2 files · 1 KB\n  index.html\n  notes.html",
      questions: [{ id: "host", question: "Where should it go?", options: [{ label: "GitHub Pages" }] }],
    };
    const items = addSiteQuestion([], question);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "permission",
      klein: "sites",
      request: { id: "q1", kind: "question", title: "Publish “X”?", detail: question.detail, questions: question.questions },
    });
    // The same question twice is one card.
    expect(addSiteQuestion(items, question)).toBe(items);
  });

  it("names sites by their title, with a random tail", () => {
    expect(newSiteId("Rainfall — Zürich 2026!")).toMatch(/^rainfall-zurich-2026-[0-9a-f]{6}$/);
    expect(newSiteId("???")).toMatch(/^site-[0-9a-f]{6}$/);
    expect(newSiteId("a".repeat(100)).length).toBeLessThanOrEqual(43);
  });
});

// ---- publishing, with the hosts faked -----------------------------------------------------------

interface Fakes {
  host: SitesHost;
  root: string;
  asked: Array<Omit<SiteQuestion, "id">>;
  deployed: Array<{ host: string; id: string; files: Record<string, string>; remote?: unknown }>;
  removed: string[];
}

/** Every file a deploy got, by path. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const { readdir } = await import("node:fs/promises");
  const walk = async (at: string, prefix: string) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(at, entry.name), `${prefix}${entry.name}/`);
      else out[`${prefix}${entry.name}`] = await readFile(join(at, entry.name), "utf8");
    }
  };
  await walk(dir, "");
  return out;
}

const keyring = new Map<string, string>();
const secrets: SecretBox = {
  seal: (value) => {
    const sealed = `sealed-${keyring.size}`;
    keyring.set(sealed, value);
    return sealed;
  },
  open: (sealed) => keyring.get(sealed),
};

async function fakes(answers: Array<Record<string, string[]> | null>, options: { failDeploy?: boolean } = {}): Promise<Fakes> {
  const root = await tempDir("klein-sites-");
  const asked: Fakes["asked"] = [];
  const deployed: Fakes["deployed"] = [];
  const removed: string[] = [];
  const ask: AskUser = async (question) => {
    asked.push(question);
    return answers.shift() ?? null;
  };
  const fake = (name: string): HostAdapter => ({
    check: async () => undefined,
    deploy: async (request) => {
      if (options.failDeploy) throw new Error("upload failed");
      deployed.push({ host: name, id: request.id, files: await snapshot(request.dir), ...(request.remote ? { remote: request.remote } : {}) });
      return { url: `https://${request.id}.${name}.example/`, remote: { project: request.id } };
    },
    remove: async (_remote, id) => {
      removed.push(id);
      return undefined;
    },
  });
  const host = new SitesHost({
    root,
    mcpScript: "x.mjs",
    platform: "linux",
    ask,
    secrets,
    find: async (name) => `/usr/bin/${name}`,
    hosts: { cloudflare: fake("cloudflare"), github: fake("github"), tailnet: fake("tailnet"), funnel: fake("funnel") },
  });
  return { host, root, asked, deployed, removed };
}

describe("publish_site", () => {
  it("asks the user where and for whom, then publishes a copy", async () => {
    const work = await tempDir("klein-site-work-");
    await writeFile(join(work, "index.html"), "<h1>Hi</h1>");
    await mkdir(join(work, "css"));
    await writeFile(join(work, "css", "site.css"), "h1{}");
    await mkdir(join(work, ".git"));
    await writeFile(join(work, ".git", "HEAD"), "ref");
    await writeFile(join(work, ".env"), "SECRET=1");
    const { host, asked, deployed, root } = await fakes([{ host: ["Cloudflare Pages"], access: ["Anyone with the link"] }]);
    const result = await host.call("chat-1", "publish_site", { title: "My notes", path: work });
    expect(result.isError).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.chatId).toBe("chat-1");
    expect(asked[0]!.title).toBe("Publish “My notes”?");
    expect(asked[0]!.questions.map((question) => question.options.map((option) => option.label))).toEqual([
      ["Cloudflare Pages", "GitHub Pages", "Tailscale: my devices", "Tailscale Funnel: anyone"],
      ["Anyone with the link", "Password protected"],
    ]);
    // Dotfiles and .git stay home.
    expect(deployed[0]!.files).toEqual({ "index.html": "<h1>Hi</h1>", "css/site.css": "h1{}" });
    const site = shownSite(text(result))!;
    expect(site).toMatchObject({ title: "My notes", host: "cloudflare", access: "public", updated: false });
    expect(site.url).toBe(`https://${site.id}.cloudflare.example/`);
    expect(text(result)).toContain(`call publish_site with site: "${site.id}"`);
    const saved = JSON.parse(await readFile(join(root, "sites.json"), "utf8")) as { sites: Array<Record<string, unknown>> };
    expect(saved.sites[0]).toMatchObject({ id: site.id, host: "cloudflare", access: "public", chatId: "chat-1", files: 2 });
    expect(await host.list()).toHaveLength(1);
  });

  it("encrypts every page with the password the user typed, and keeps only the key", async () => {
    const { host, asked, deployed, root } = await fakes([
      { host: ["Tailscale: my devices"], access: ["Password protected"] },
      { password: ["hunter22"] },
    ]);
    const result = await host.call("chat-1", "publish_site", { title: "Plan", html: "<p>The plan</p>" });
    expect(result.isError).toBeUndefined();
    expect(asked[1]!.questions[0]).toMatchObject({ id: "password", secret: true, allowOther: true });
    const page = deployed[0]!.files["index.html"]!;
    expect(page).not.toContain("The plan");
    expect(await browserOpen(page, "hunter22")).toBe("<p>The plan</p>");
    const stored = await readFile(join(root, "sites.json"), "utf8");
    expect(stored).not.toContain("hunter22");
    expect(text(result)).not.toContain("hunter22");
    const [site] = await host.list();
    expect(site).toMatchObject({ access: "password", keyKept: true });
    expect(site!.passwordKept).toBeUndefined();
    expect(await host.password(site!.id)).toBeUndefined();
  });

  it("keeps a password it made up, for the user to copy", async () => {
    const { host, deployed } = await fakes([{ host: ["GitHub Pages"], access: ["Password protected"] }, { password: ["Make one up"] }]);
    await host.call("chat-1", "publish_site", { title: "Plan", html: "<p>x</p>" });
    const [site] = await host.list();
    expect(site!.passwordKept).toBe(true);
    const password = (await host.password(site!.id))!;
    expect(password).toMatch(/^[a-z2-9-]{19}$/);
    expect(await browserOpen(deployed[0]!.files["index.html"]!, password)).toBe("<p>x</p>");
  });

  it("updates a site in place without asking from the chat that published it, with the same host, address and key", async () => {
    const { host, asked, deployed } = await fakes([
      { host: ["Tailscale Funnel: anyone"], access: ["Password protected"] },
      { password: ["swordfish"] },
    ]);
    const first = shownSite(text(await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v1</p>" })))!;
    const again = await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v2</p>", site: first.id });
    expect(again.isError).toBeUndefined();
    expect(asked).toHaveLength(2);
    expect(deployed[1]).toMatchObject({ host: "funnel", id: first.id, remote: { project: first.id } });
    expect(await browserOpen(deployed[1]!.files["index.html"]!, "swordfish")).toBe("<p>v2</p>");
    expect(shownSite(text(again))).toMatchObject({ id: first.id, url: first.url, updated: true });
    expect(text(again)).toMatch(/^Updated “Demo”/);
  });

  it("asks before another chat replaces a site, showing what would go up", async () => {
    const work = await tempDir("klein-site-work-");
    await writeFile(join(work, "index.html"), "<p>other</p>");
    await writeFile(join(work, "credentials.json"), "{}");
    const { host, asked, deployed, root } = await fakes([{ host: ["Cloudflare Pages"], access: ["Anyone with the link"] }, null, { update: ["Update"] }]);
    const first = shownSite(text(await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v1</p>" })))!;
    expect(JSON.parse(await readFile(join(root, "sites.json"), "utf8")).sites[0]).toMatchObject({ publishedBy: "chat-1", chatId: "chat-1" });

    // Skipped: nothing changes.
    const refused = await host.call("chat-2", "publish_site", { title: "Demo", path: work, site: first.id }, work);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("chose not to update");
    expect(deployed).toHaveLength(1);
    expect(asked[1]).toMatchObject({ chatId: "chat-2", title: `Update “Demo” at ${first.url}?` });
    expect(asked[1]!.detail).toBe("the chat's folder · 2 files · 14 B\n  credentials.json\n  index.html");
    expect(asked[1]!.questions[0]!.options.map((option) => option.label)).toEqual(["Update"]);

    // Allowed: it goes up, and chat-2 (now the last to update it) may update it again without asking.
    await host.call("chat-2", "publish_site", { title: "Demo", path: work, site: first.id }, work);
    expect(deployed).toHaveLength(2);
    await host.call("chat-2", "publish_site", { title: "Demo", html: "<p>v3</p>", site: first.id });
    // And so may the chat that published it first.
    await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v4</p>", site: first.id });
    expect(asked).toHaveLength(3);
    expect(deployed).toHaveLength(4);
    expect(JSON.parse(await readFile(join(root, "sites.json"), "utf8")).sites[0]).toMatchObject({ publishedBy: "chat-1", chatId: "chat-1" });
  });

  it("shows the user what would be published: where, how much, and the first files", async () => {
    const work = await tempDir("klein-site-work-");
    await mkdir(join(work, "site"));
    await writeFile(join(work, "site", "index.html"), "x".repeat(2048));
    for (let i = 0; i < 10; i += 1) await writeFile(join(work, "site", `page-${i}.html`), "y");
    const { host, asked } = await fakes([null, null, null]);
    await host.call("chat-1", "publish_site", { title: "Big", path: "site" }, work);
    expect(asked[0]!.detail).toBe(
      ["site · 11 files · 2.0 KB", "  index.html", ...[0, 1, 2, 3, 4, 5, 6].map((i) => `  page-${i}.html`), "  +3 more"].join("\n"),
    );
    await host.call("chat-1", "publish_site", { title: "One", path: join(work, "site", "page-1.html") }, "/somewhere/else");
    expect(asked[1]!.detail).toBe(`${join(work, "site", "page-1.html")} · 1 page · 1 B`);
    await host.call("chat-1", "publish_site", { title: "Page", html: "<p>hello</p>" });
    expect(asked[2]!.detail).toBe("A single page the agent wrote (12 B), published as index.html.");
  });

  it("asks again for a protected site's password when the keyring lost its key", async () => {
    const { host, asked, deployed } = await fakes([
      { host: ["Cloudflare Pages"], access: ["Password protected"] },
      { password: ["first-pass"] },
      { password: ["first-pass"] },
    ]);
    const first = shownSite(text(await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v1</p>" })))!;
    keyring.clear();
    await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v2</p>", site: first.id });
    expect(asked).toHaveLength(3);
    expect(asked[2]!.questions[0]!.question).toContain("doesn't have this site's key");
    // Same salt, so the same password still opens it (and open tabs stay unlocked).
    expect(readSealedPage(deployed[1]!.files["index.html"]!)!.salt).toBe(readSealedPage(deployed[0]!.files["index.html"]!)!.salt);
    expect(await browserOpen(deployed[1]!.files["index.html"]!, "first-pass")).toBe("<p>v2</p>");
  });

  it("publishes nothing when the user skips the card", async () => {
    const { host, deployed, root } = await fakes([null]);
    const result = await host.call("chat-1", "publish_site", { title: "Nope", html: "<p>x</p>" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("chose not to publish");
    expect(deployed).toHaveLength(0);
    expect(await host.list()).toEqual([]);
    await expect(readFile(join(root, "sites.json"), "utf8")).rejects.toThrow();
  });

  it("checks what it was given before asking the user anything", async () => {
    const work = await tempDir("klein-site-work-");
    await writeFile(join(work, "notes.md"), "# hi");
    await mkdir(join(work, "empty"));
    const { host, asked } = await fakes([]);
    const error = async (args: Record<string, unknown>) => {
      const result = await host.call("chat-1", "publish_site", { title: "T", ...args });
      expect(result.isError).toBe(true);
      return text(result);
    };
    expect(await error({})).toContain("either html or path");
    expect(await error({ title: "", html: "<p></p>" })).toContain("title is required");
    expect(await error({ path: join(work, "notes.md") })).toContain(".html page");
    expect(await error({ path: join(work, "empty") })).toContain("no index.html");
    expect(await error({ path: join(work, "missing") })).toContain("doesn't exist");
    expect(await error({ html: "<p>x</p>", site: "gone-abc123" })).toContain("no site gone-abc123");
    expect(asked).toHaveLength(0);
  });

  it("resolves a relative path against the chat's folder, and publishes a lone page as index.html", async () => {
    const work = await tempDir("klein-site-work-");
    await writeFile(join(work, "report.html"), "<p>report</p>");
    const { host, deployed } = await fakes([{ host: ["GitHub Pages"], access: ["Anyone with the link"] }]);
    const result = await host.call("chat-1", "publish_site", { title: "Report", path: "report.html" }, work);
    expect(result.isError).toBeUndefined();
    expect(deployed[0]!.files).toEqual({ "index.html": "<p>report</p>" });
  });

  it("doesn't follow a symlink out of the folder", async () => {
    const work = await tempDir("klein-site-work-");
    const outside = await tempDir("klein-site-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await writeFile(join(work, "index.html"), "<p>x</p>");
    await symlink(join(outside, "secret.txt"), join(work, "leak.txt"));
    const { host, deployed } = await fakes([{ host: ["GitHub Pages"], access: ["Anyone with the link"] }]);
    await host.call("chat-1", "publish_site", { title: "X", path: work });
    expect(Object.keys(deployed[0]!.files)).toEqual(["index.html"]);
  });

  it("leaves nothing behind when the host fails", async () => {
    const { host, root } = await fakes([{ host: ["Cloudflare Pages"], access: ["Anyone with the link"] }], { failDeploy: true });
    const result = await host.call("chat-1", "publish_site", { title: "X", html: "<p>x</p>" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("upload failed");
    expect(await host.list()).toEqual([]);
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(root).catch(() => [])).toEqual([]);
  });

  it("lists sites for the agent, unpublishes, and changes a password", async () => {
    const { host, deployed, removed } = await fakes([{ host: ["Cloudflare Pages"], access: ["Password protected"] }, { password: ["old-pass"] }]);
    const site = shownSite(text(await host.call("chat-1", "publish_site", { title: "Demo", html: "<p>v1</p>" })))!;
    expect(text(await host.call("chat-1", "list_sites", {}))).toContain(`${site.id}: “Demo”`);
    const changed = await host.changePassword(site.id);
    expect(changed.password).toBeDefined();
    const page = deployed[1]!.files["index.html"]!;
    expect(await browserOpen(page, changed.password!)).toBe("<p>v1</p>");
    await expect(browserOpen(page, "old-pass")).rejects.toThrow();
    expect(await host.password(site.id)).toBe(changed.password);
    await host.changePassword(site.id, "typed-pass");
    expect((await host.list())[0]!.passwordKept).toBeUndefined();
    expect(await browserOpen(deployed[2]!.files["index.html"]!, "typed-pass")).toBe("<p>v1</p>");
    await host.unpublish(site.id);
    expect(removed).toEqual([site.id]);
    expect(await host.list()).toEqual([]);
    expect(text(await host.call("chat-1", "list_sites", {}))).toContain("No sites");
  });
});

// ---- the hosts' CLIs, mocked ------------------------------------------------------------------

function fakeRunner(answer: (command: string, args: string[], options?: RunOptions) => Partial<RunResult> | undefined) {
  const calls: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [];
  const run = vi.fn(async (command: string, args: string[], options?: RunOptions): Promise<RunResult> => {
    calls.push({ command, args, ...(options?.env ? { env: options.env } : {}) });
    return { code: 0, stdout: "", stderr: "", ...answer(command, args, options) };
  });
  return { run, calls };
}

const find = async (name: string) => `/bin/${name}`;
const missing = async () => undefined;

describe("Cloudflare Pages", () => {
  it("creates the project, deploys, and reads its pages.dev name", async () => {
    const { run, calls } = fakeRunner((_command, args) => {
      if (args[0] === "whoami") return { stdout: JSON.stringify({ loggedIn: true, accounts: [{ id: "acc1" }] }) };
      if (args.join(" ") === "pages project list --json") {
        return { stdout: JSON.stringify([{ "Project Name": "demo-abc123", "Project Domains": "demo-abc123-x1.pages.dev, demo.example.com" }]) };
      }
      return undefined;
    });
    const host = cloudflareHost(run, find);
    const result = await host.deploy({ id: "demo-abc123", title: "Demo", dir: "/out" });
    expect(result).toEqual({ url: "https://demo-abc123-x1.pages.dev/", remote: { project: "demo-abc123", accountId: "acc1" } });
    expect(calls.map((call) => call.args.slice(0, 3).join(" "))).toEqual(["whoami --json", "pages project create", "pages deploy /out", "pages project list"]);
    expect(calls[2]!.args).toEqual(expect.arrayContaining(["--project-name", "demo-abc123", "--branch", "main"]));
    expect(calls[2]!.env).toMatchObject({ CLOUDFLARE_ACCOUNT_ID: "acc1" });
    // An update deploys to the same project without creating it.
    calls.length = 0;
    await host.deploy({ id: "demo-abc123", title: "Demo", dir: "/out", remote: result.remote });
    expect(calls.map((call) => call.args.slice(0, 2).join(" "))).toEqual(["pages deploy", "pages project"]);
    calls.length = 0;
    await host.remove(result.remote, "demo-abc123");
    expect(calls[0]!.args).toEqual(["pages", "project", "delete", "demo-abc123", "--yes"]);
  });

  it("says to run wrangler login, or to install it", async () => {
    const { run } = fakeRunner(() => ({ stdout: JSON.stringify({ loggedIn: false }) }));
    await expect(cloudflareHost(run, find).check()).rejects.toThrow("Run `wrangler login`");
    await expect(cloudflareHost(run, find).check()).rejects.toBeInstanceOf(SiteSetupError);
    await expect(cloudflareHost(run, missing).check()).rejects.toThrow("wrangler isn't installed. Install it with `npm install -g wrangler`");
  });
});

describe("GitHub Pages", () => {
  it("creates a public repository, pushes one commit with gh's credentials, and turns on Pages", async () => {
    const dir = await tempDir("klein-site-out-");
    const { run, calls } = fakeRunner((command, args) => {
      if (command === "/bin/gh" && args[1] === "user") return { stdout: JSON.stringify({ login: "Octo", id: 42 }) };
      if (command === "/bin/gh" && args.at(-1) === ".html_url") return { stdout: "https://octo.github.io/demo-abc123/\n" };
      return undefined;
    });
    const host = githubHost(run, find);
    const result = await host.deploy({ id: "demo-abc123", title: "Demo", dir });
    expect(result.url).toBe("https://octo.github.io/demo-abc123/");
    expect(result.remote).toEqual({ owner: "Octo", repo: "demo-abc123" });
    expect(result.note).toContain("a minute");
    expect(await readFile(join(dir, ".nojekyll"), "utf8")).toBe("");
    const lines = calls.map((call) => `${call.command.replace("/bin/", "")} ${call.args.join(" ")}`);
    expect(lines[1]).toBe("gh repo create Octo/demo-abc123 --public --description Demo (published with Klein)");
    expect(lines.filter((line) => line.startsWith("git ")).map((line) => line.split(" ")[1])).toEqual(["init", "add", "commit", "-c"]);
    const push = calls.find((call) => call.args.includes("push"))!;
    expect(push.args).toEqual(expect.arrayContaining(["credential.helper=", 'credential.helper=!"/bin/gh" auth git-credential', "--force", "https://github.com/Octo/demo-abc123.git", "HEAD:main"]));
    expect(push.env).toMatchObject({ GIT_AUTHOR_EMAIL: "42+Octo@users.noreply.github.com", GIT_WORK_TREE: dir });
    expect(lines).toContain("gh api -X POST repos/Octo/demo-abc123/pages -f source[branch]=main -f source[path]=/");
  });

  it("says to run gh auth login", async () => {
    const { run } = fakeRunner(() => ({ code: 1, stderr: "not logged in" }));
    await expect(githubHost(run, find).check()).rejects.toThrow("Run `gh auth login`");
  });

  it("turns off Pages when it can't delete the repository, and says so", async () => {
    const { run, calls } = fakeRunner((_command, args) => (args[1] === "delete" ? { code: 1, stderr: "HTTP 403: Must have admin rights (delete_repo)" } : undefined));
    const note = await githubHost(run, find).remove({ owner: "Octo", repo: "demo-abc123" }, "demo-abc123");
    expect(note).toContain("gh auth refresh -s delete_repo");
    expect(calls.at(-1)!.args).toEqual(["api", "-X", "DELETE", "repos/Octo/demo-abc123/pages"]);
  });
});

describe("Tailscale", () => {
  const status = { stdout: JSON.stringify({ BackendState: "Running", Self: { DNSName: "box.tail1.ts.net." } }) };

  it("serves the site on its own port and path, tailnet only or through Funnel", async () => {
    for (const mode of ["tailnet", "funnel"] as const) {
      const { run, calls } = fakeRunner((_command, args) => (args[0] === "status" ? status : undefined));
      const host = tailscaleHost(run, find, mode, { target: async (id) => `http://127.0.0.1:41234/${id}` });
      const result = await host.deploy({ id: "demo-abc123", title: "Demo", dir: "/out" });
      const port = mode === "funnel" ? 8443 : 8444;
      expect(result.url).toBe(`https://box.tail1.ts.net:${port}/demo-abc123/`);
      expect(result.note).toContain("whether or not Klein is running");
      expect(calls[1]!.args).toEqual([mode === "funnel" ? "funnel" : "serve", "--bg", "--yes", `--https=${port}`, "--set-path", "/demo-abc123", "http://127.0.0.1:41234/demo-abc123"]);
      calls.length = 0;
      await host.remove(result.remote, "demo-abc123");
      expect(calls[0]!.args).toEqual([mode === "funnel" ? "funnel" : "serve", `--https=${port}`, "--set-path", "/demo-abc123", "off"]);
    }
  });

  it("says to run tailscale up, or to make the user an operator", async () => {
    const down = fakeRunner(() => ({ stdout: JSON.stringify({ BackendState: "Stopped" }) }));
    await expect(tailscaleHost(down.run, find, "tailnet", { target: async (id) => `http://127.0.0.1:41234/${id}` }).check()).rejects.toThrow("Run `tailscale up`");
    const denied = fakeRunner((_command, args) =>
      args[0] === "status" ? status : { code: 1, stderr: "sending serve config: Access denied: serve config denied\nTo not require root, use 'sudo tailscale set --operator=$USER' once." },
    );
    await expect(tailscaleHost(denied.run, find, "tailnet", { target: async (id) => `http://127.0.0.1:41234/${id}` }).deploy({ id: "demo-abc123", title: "D", dir: "/o" })).rejects.toThrow(
      "sudo tailscale set --operator=$USER",
    );
    await expect(tailscaleHost(down.run, missing, "funnel", { target: async (id) => `http://127.0.0.1:41234/${id}` }).check()).rejects.toThrow("tailscale isn't installed");
  });
});


describe("Tailscale sites without Klein running", () => {
  it("hands Tailscale the site's own folder, and puts the old files back if it won't take new ones", async () => {
    const root = await tempDir("klein-sites-");
    const dirs: string[] = [];
    let fail = false;
    const tailnet: HostAdapter = {
      check: async () => undefined,
      deploy: async (request) => {
        dirs.push(request.dir);
        if (fail) throw new Error("tailscale said no");
        return { url: `https://box.ts.net:8444/${request.id}/`, remote: { port: 8444, path: `/${request.id}` } };
      },
      remove: async () => undefined,
    };
    const answers: Array<Record<string, string[]> | null> = [{ host: ["Tailscale: my devices"], access: ["Anyone with the link"] }];
    const host = new SitesHost({
      root,
      mcpScript: "x.mjs",
      platform: "linux",
      ask: async () => answers.shift() ?? null,
      secrets,
      find: async (name) => `/usr/bin/${name}`,
      hosts: { tailnet },
    });
    const site = shownSite(text(await host.call("chat-1", "publish_site", { title: "Rain", html: "<p>v1</p>" })))!;
    const out = join(root, site.id, "out");
    // The folder Tailscale serves is the one that stays: no Klein needed to keep it up.
    expect(dirs[0]).toBe(out);
    expect(await readFile(join(out, "index.html"), "utf8")).toBe("<p>v1</p>");

    fail = true;
    const failed = await host.call("chat-1", "publish_site", { title: "Rain", html: "<p>v2</p>", site: site.id });
    expect(failed.isError).toBe(true);
    expect(dirs[1]).toBe(out);
    expect(await readFile(join(out, "index.html"), "utf8")).toBe("<p>v1</p>");
  });

  it("points sites an older Klein served from its window at the site service, once", async () => {
    const root = await tempDir("klein-sites-");
    await writeFile(
      join(root, "sites.json"),
      JSON.stringify({
        version: 1,
        localPort: 41234,
        servicePort: 47001,
        sites: [
          { id: "rain-3f9a1c", title: "Rain", host: "tailnet", access: "public", url: "u", createdAt: 1, publishedAt: 1, remote: { port: 8444, path: "/rain-3f9a1c" } },
          { id: "snow-3f9a1c", title: "Snow", host: "cloudflare", access: "public", url: "u", createdAt: 1, publishedAt: 1, remote: { project: "snow-3f9a1c" } },
        ],
      }),
    );
    const { run, calls } = fakeRunner(() => undefined);
    const ensured: number[] = [];
    const service = { ensure: async (port: number) => void ensured.push(port), remove: async () => undefined };
    const host = new SitesHost({ root, mcpScript: "x.mjs", platform: "linux", ask: async () => null, secrets, run, find, service });
    await host.start();
    expect(ensured).toEqual([47001]);
    expect(calls.map((call) => call.args)).toEqual([["serve", "--bg", "--yes", "--https=8444", "--set-path", "/rain-3f9a1c", "http://127.0.0.1:47001/rain-3f9a1c"]]);
    const saved = JSON.parse(await readFile(join(root, "sites.json"), "utf8"));
    expect(saved.localPort).toBeUndefined();
    expect(saved.served).toBe("service");
    // Next start: the service is brought up to date, but nothing is pointed again.
    calls.length = 0;
    const again = new SitesHost({ root, mcpScript: "x.mjs", platform: "linux", ask: async () => null, secrets, run, find, service });
    await again.start();
    expect(ensured).toEqual([47001, 47001]);
    expect(calls).toHaveLength(0);
  });
});

// ---- Klein's server for Tailscale sites -------------------------------------------------------

function get(port: number, path: string): Promise<{ status: number; body: string; location?: string; type?: string }> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += String(chunk)));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body,
          ...(response.headers.location ? { location: response.headers.location } : {}),
          ...(response.headers["content-type"] ? { type: response.headers["content-type"] } : {}),
        }),
      );
    })
      .on("error", reject)
      .end();
  });
}

describe("the site server", () => {
  it("serves a site's files under its id, and nothing else", async () => {
    const dir = await tempDir("klein-site-serve-");
    await writeFile(join(dir, "index.html"), "<p>home</p>");
    await mkdir(join(dir, "docs"));
    await writeFile(join(dir, "docs", "index.html"), "<p>docs</p>");
    await writeFile(join(dir, "app.js"), "1");
    const outside = await tempDir("klein-site-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(join(outside, "secret.txt"), join(dir, "leak.txt"));
    const server = new SiteServer({ folder: (id) => (id === "demo-abc123" ? dir : undefined) });
    cleanups.push(() => server.close());
    const port = await server.listen();
    expect(await get(port, "/demo-abc123/")).toMatchObject({ status: 200, body: "<p>home</p>", type: "text/html; charset=utf-8" });
    expect(await get(port, "/demo-abc123")).toMatchObject({ status: 308, location: "/demo-abc123/" });
    expect(await get(port, "/demo-abc123/docs")).toMatchObject({ status: 308, location: "/demo-abc123/docs/" });
    expect(await get(port, "/demo-abc123/docs/")).toMatchObject({ status: 200, body: "<p>docs</p>" });
    expect(await get(port, "/demo-abc123/app.js")).toMatchObject({ status: 200, type: "text/javascript; charset=utf-8" });
    // tailscale serve may hand the path on with its mount point.
    expect(await get(port, "/demo-abc123/demo-abc123/app.js")).toMatchObject({ status: 200, body: "1" });
    expect((await get(port, "/demo-abc123/leak.txt")).status).toBe(404);
    expect((await get(port, "/demo-abc123/%2e%2e/%2e%2e/etc/passwd")).status).toBe(404);
    expect((await get(port, "/other-abc123/")).status).toBe(404);
  });

  it("parses request paths", () => {
    expect(siteRequest("/demo-abc123/a/b.css?x=1")).toEqual({ id: "demo-abc123", rest: ["a", "b.css"] });
    expect(siteRequest("/demo-abc123/../x")).toBeUndefined();
    expect(siteRequest("/demo-abc123/a%2f..%2fb")).toBeUndefined();
    expect(siteRequest("/")).toBeUndefined();
  });
});

describe("the site service", () => {
  it("writes a systemd user unit that runs the server with Klein's binary, then enables and starts it", async () => {
    const root = await tempDir("klein-sites-");
    const units = await tempDir("klein-units-");
    const script = join(await tempDir("klein-dist-"), "site-server.mjs");
    await writeFile(script, "// server v1");
    const { run, calls } = fakeRunner(() => undefined);
    const service = new SiteService({ root, script, runtime: "/opt/Klein/klein", platform: "linux", run, unitDir: units, ready: async () => true });
    await service.ensure(47001);
    const copy = join(root, "server", "site-server.mjs");
    expect(await readFile(copy, "utf8")).toBe("// server v1");
    const unit = await readFile(join(units, "klein-sites.service"), "utf8");
    expect(unit).toBe(systemdUnit("/opt/Klein/klein", copy, root, 47001));
    expect(unit).toContain("Environment=ELECTRON_RUN_AS_NODE=1");
    expect(unit).toContain(`ExecStart="/opt/Klein/klein" ${JSON.stringify(copy)} "--root" ${JSON.stringify(root)} "--port" "47001"`);
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("WantedBy=default.target");
    expect(calls.map((call) => call.args)).toEqual([
      ["--user", "daemon-reload"],
      ["--user", "enable", "klein-sites.service"],
      ["--user", "restart", "klein-sites.service"],
    ]);

    // Nothing changed: just made sure it runs.
    calls.length = 0;
    await service.ensure(47001);
    expect(calls.map((call) => call.args)).toEqual([
      ["--user", "enable", "klein-sites.service"],
      ["--user", "start", "klein-sites.service"],
    ]);

    // A newer Klein's script: restarted, without a reload.
    calls.length = 0;
    await writeFile(script, "// server v2");
    await service.ensure(47001);
    expect(await readFile(copy, "utf8")).toBe("// server v2");
    expect(calls.map((call) => call.args)).toEqual([
      ["--user", "enable", "klein-sites.service"],
      ["--user", "restart", "klein-sites.service"],
    ]);
  });

  it("says where to look when it doesn't come up, and refuses where it has no service manager", async () => {
    const root = await tempDir("klein-sites-");
    const script = join(root, "s.mjs");
    await writeFile(script, "x");
    const { run } = fakeRunner(() => undefined);
    const down = new SiteService({ root, script, runtime: "k", platform: "linux", run, unitDir: await tempDir("u-"), ready: async () => false });
    await expect(down.ensure(47001)).rejects.toThrow("journalctl --user -u klein-sites");
    const windows = new SiteService({ root, script, runtime: "k", platform: "win32", run, unitDir: await tempDir("u-") });
    await expect(windows.ensure(47001)).rejects.toThrow("Linux and macOS only");
  }, 15_000);

  it("is removed with the last Tailscale site", async () => {
    let removed = 0;
    const service = { ensure: async () => undefined, remove: async () => void (removed += 1) };
    const root = await tempDir("klein-sites-");
    const answers: Array<Record<string, string[]> | null> = [
      { host: ["Tailscale: my devices"], access: ["Anyone with the link"] },
      { host: ["Tailscale: my devices"], access: ["Anyone with the link"] },
    ];
    const tailnet: HostAdapter = {
      check: async () => undefined,
      deploy: async (request) => ({ url: `https://box/${request.id}/`, remote: { port: 8444, path: `/${request.id}` } }),
      remove: async () => undefined,
    };
    const host = new SitesHost({ root, mcpScript: "x.mjs", platform: "linux", ask: async () => answers.shift() ?? null, secrets, find, service, hosts: { tailnet } });
    const a = shownSite(text(await host.call("c", "publish_site", { title: "A", html: "<p>a</p>" })))!;
    const b = shownSite(text(await host.call("c", "publish_site", { title: "B", html: "<p>b</p>" })))!;
    await host.unpublish(a.id);
    expect(removed).toBe(0);
    await host.unpublish(b.id);
    expect(removed).toBe(1);
  });
});

it("doesn't publish or update a site from a chat that is only looking", async () => {
  const root = await tempDir("klein-sites-");
  let looking = true;
  const host = new SitesHost({
    root, mcpScript: "x.mjs", platform: "linux", secrets, looksOnly: () => looking,
    ask: async () => ({ host: ["Cloudflare Pages"], access: ["Anyone with the link"] }),
    find: async (name) => `/usr/bin/${name}`,
    hosts: { cloudflare: { deploy: async ({ id }: { id: string }) => ({ url: `https://${id}.example/`, remote: { project: id } }) } as never },
  });
  const publish = () => host.call("chat-1", "publish_site", { title: "Notes", html: "<h1>Hi</h1>" });
  const refused = await publish();
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused.content)).toContain("READ_ONLY");
  expect(await host.list()).toEqual([]);
  expect((await host.call("chat-1", "list_sites", {})).isError).not.toBe(true);
  looking = false;
  expect(JSON.stringify((await publish()).content)).not.toContain("READ_ONLY");
});
