// Real unpacked extension, native host and file selection in a disposable
// Chromium profile. Only a local test page gets the generated files.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import { BrowserHub, browserSocketPath, ComputerService, DEFAULT_COMPUTER_SETTINGS, findExecutable, installBrowserHost } from "@klein-kit/computer";

const chromium = process.platform === "linux" && process.env.KLEIN_GUI_TESTS === "1" ? await findExecutable("chromium") : undefined;

it.runIf(chromium)("attaches files to a hidden input in a shadow root through Klein's browser host", async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), "klein-upload-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const profile = join(dir, "chromium");
  await mkdir(profile);
  const hostScript = join(dir, "host.mjs");
  await build({ entryPoints: ["src/browser-host/main.ts"], platform: "node", format: "esm", bundle: true, outfile: hostScript });
  const setup = await installBrowserHost({
    paths: { configHome: dir, dataDir: join(dir, "data") },
    runtime: process.execPath,
    hostScript,
    extensionSource: resolve("resources/browser-extension"),
  });
  const hub = await BrowserHub.listen({ path: browserSocketPath(dir) });
  onTestFinished(() => hub.close());
  const service = new ComputerService({
    host: () => undefined, browser: () => hub, stateDir: join(dir, "state"), homesDir: join(dir, "homes"),
    settings: () => ({ ...DEFAULT_COMPUTER_SETTINGS, enabled: true }),
    ask: async (prompt) => prompt.kind === "site" ? "chat" : "allow",
    remember: () => {}, audit: null,
  });
  onTestFinished(() => service.dispose());
  const server = createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<input type="file" aria-label="Single"><input type="file" disabled><div></div><output></output>
      <script>
        const root = document.querySelector('div').attachShadow({mode: 'open'});
        root.innerHTML = '<input type="file" hidden multiple accept=".txt" aria-label="Attachments">';
        const field = root.firstChild;
        const events = [];
        field.oninput = () => events.push('input');
        field.onchange = async () => {
          events.push('change');
          const [a,b] = field.files;
          document.querySelector('output').textContent = [events.join(','), a.name, await a.text(), b.name, (await b.text()).length].join('|');
        };
      </script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => { server.close(); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no test port");
  const url = `http://127.0.0.1:${address.port}/`;
  const browser = spawn(chromium!, [
    "--headless", "--no-first-run", "--disable-gpu", "--disable-background-networking", `--user-data-dir=${profile}`,
    `--disable-extensions-except=${setup.extensionDir}`, `--load-extension=${setup.extensionDir}`, "about:blank",
  ], { stdio: "ignore", env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, XDG_RUNTIME_DIR: dir } });
  onTestFinished(async () => {
    if (browser.exitCode === null && !browser.signalCode) {
      browser.kill();
      await once(browser, "exit");
    }
  });
  await vi.waitFor(() => expect(hub.connected).toBe(true), { timeout: 10_000 });

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await service.call({ chatId: "upload" }, name, args);
    const body = result.content[0];
    if (body?.type !== "text") throw new Error("missing response");
    return body.text;
  };
  const { tab } = JSON.parse(await call("browser_open", { url }));
  const read = await call("browser_read", { tab, query: "type=file", include_screenshot: false });
  expect(read).toContain('type=file accept=".txt" [multiple] (hidden)');
  const single = read.match(/(r\d+) file "Single"/)![1];
  const disabled = read.match(/(r\d+) file type=file \[disabled\]/)![1];
  const ref = read.match(/(r\d+) file "Attachments"/)![1];
  const paths = [join(dir, "sample 1.txt"), join(dir, "large.txt")];
  await writeFile(paths[0]!, "hello");
  await writeFile(paths[1]!, "x".repeat(2_000_000));
  expect(await call("browser_upload", { tab, ref: disabled, paths })).toContain("is disabled");
  expect(await call("browser_upload", { tab, ref: single, paths })).toContain("accepts only one file");
  expect(await call("browser_upload", { tab, ref, paths })).toContain('"attached":2');
  const expected = "input,change|sample 1.txt|hello|large.txt|2000000";
  expect(await call("browser_wait", { tab, text: expected, ms: 3000 })).toContain('"matched":true');
  expect(await call("browser_read", { tab, include_screenshot: false })).toContain('value="sample 1.txt, large.txt"');
  expect(await call("browser_upload", { tab, ref: single, paths: [paths[0]] })).toContain('"attached":1');
  expect(await call("browser_read", { tab, include_screenshot: false })).toContain('file "Single" type=file value="sample 1.txt"');

  // The same URL and refs after a reload are a different document.
  const target = { chat: { id: "upload" }, tab: Number(tab.slice(1)), ref, count: paths.length, url };
  const { context } = await hub.call<{ context: string }>("page.uploadTarget", target);
  await call("browser_navigate", { tab, action: "reload" });
  await call("browser_read", { tab, include_screenshot: false });
  await expect(hub.call("page.upload", { ...target, context, files: paths })).rejects.toMatchObject({ code: "STALE_ELEMENT" });
});
