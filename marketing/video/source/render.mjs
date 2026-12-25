// Films film.html into ../klein.mp4. Needs Chromium and ffmpeg: node marketing/video/source/render.mjs [frame ...]
// With frame numbers it saves only those, as PNG, in the folder it was started from.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, normalize } from "node:path";

const marketing = join(import.meta.dirname, "../.."), FRAMES = 420, TABS = 4, only = process.argv.slice(2).map(Number);
const types = { ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (q, r) => {
  try { const path = normalize(new URL(q.url, "http://x").pathname); const file = await readFile(join(marketing, path)); r.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(file); }
  catch { r.writeHead(404).end(); }
}).listen(0, "127.0.0.1");
await new Promise((done) => server.once("listening", done));
const url = `http://127.0.0.1:${server.address().port}/video/source/film.html`;

async function tab() {
  const profile = await mkdtemp(join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "klein-film-"));
  const chrome = spawn(process.env.CHROMIUM ?? "chromium", ["--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "--force-color-profile=srgb", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const port = await new Promise((done) => { let said = ""; chrome.stderr.on("data", (d) => { const m = (said += d).match(/127\.0\.0\.1:(\d+)/); if (m) done(m[1]); }); });
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"), ws = new WebSocket(page.webSocketDebuggerUrl), waits = new Map();
  await new Promise((done) => { ws.onopen = done; }); let id = 0;
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); waits.get(m.id)?.(m.result); waits.delete(m.id); };
  const send = (method, params = {}) => new Promise((done) => { waits.set(++id, done); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true })).result?.value;
  await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url });
  for (let i = 0; (await js("document.title")) !== "ready"; i++) { if (i > 100) throw new Error("The film didn't load."); await new Promise((r) => setTimeout(r, 100)); }
  return {
    shoot: async (frame) => { await js(`draw(${frame}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`); return Buffer.from((await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true })).data, "base64"); },
    close: async () => { ws.close(); chrome.kill(); await new Promise((r) => chrome.once("exit", r)); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); },
  };
}

const list = only.length ? only : Array.from({ length: FRAMES }, (_, i) => i), shots = [], tabs = await Promise.all(Array.from({ length: Math.min(TABS, list.length) }, tab));
let next = 0;
await Promise.all(tabs.map(async (t) => { while (next < list.length) { const i = next++; shots[i] = await t.shoot(list[i]); } await t.close(); }));
server.close();
if (only.length) await Promise.all(list.map((f, i) => writeFile(`frame-${f}.png`, shots[i])));
else {
  const film = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", "30", "-c:v", "png", "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", join(marketing, "video/klein.mp4")], { stdio: ["pipe", "inherit", "inherit"] });
  for (const shot of shots) if (!film.stdin.write(shot)) await new Promise((r) => film.stdin.once("drain", r));
  film.stdin.end(); process.exitCode = await new Promise((r) => film.once("exit", r));
}
