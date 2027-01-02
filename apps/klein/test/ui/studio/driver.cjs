// Runs inside run.sh's sandbox: the real app, with agents and the network answered here.
const { existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { app, ipcMain } = require("electron");
const { chats } = require("/work/profile/workspace.json");
const W = Number(process.env.STUDIO_W), H = Number(process.env.STUDIO_H);
const errors = [];
const t0 = Date.now();
const stub = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, async (...a) => ({ ok: true, value: await handler(...a) })); };
const efforts = { reasoningEfforts: ["low", "medium", "high", "xhigh", "max"], defaultReasoningEffort: "medium" };
const models = [
  { id: "claude-opus-5-6", displayName: "Opus 5.6", isDefault: true, description: "Most capable" },
  { id: "claude-sonnet-5-6", displayName: "Sonnet 5.6", description: "For everyday tasks" },
  { id: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Fastest" },
].map((m) => ({ ...m, ...efforts }));

app.once("browser-window-created", (_, win) => {
  stub("session:list-models", () => models);
  stub("providers:models", () => ({ models, modelChangeSupported: true, effortSupported: true }));
  stub("session:warm", () => false);
  stub("backdrops:search", () => ({ wallpapers: [], lastPage: 1 }));
  // The snapshot has the images but not the library that lists them.
  stub("backdrops:read", (_, { id }) => {
    const dir = "/work/profile/backdrops", file = existsSync(dir) && readdirSync(dir).find((name) => name.startsWith(id + "."));
    return file ? readFileSync(dir + "/" + file) : null;
  });
  stub("providers:list", () => ["claude", "codex", "cursor", "antigravity"].map((provider) => ({ provider, installed: true, authenticated: true, version: "1.0.0" })));
  stub("session:start", (_, r) => ({
    ...r, ...chats.find((c) => c.id === r.chatId), sessionId: "s-" + r.chatId, cwd: "/work", local: true, running: false,
    modelChangeSupported: true, modelDiscoverySupported: true, attachmentsSupported: true, effortSupported: true, steering: "native", joinsTurns: true,
  }));
  // What the app asks while it starts, a scenario answers from here.
  require("./scenario.cjs").setup?.(stub);
  win.webContents.on("console-message", (e) => { if (e.level === "error") errors.push(e.message); });
  win.webContents.once("render-process-gone", (_, d) => { console.error("PAGE CRASHED", d.reason); app.exit(1); });
  win.webContents.once("did-finish-load", () => run(win).then(() => {
    if (errors.length) console.log("console errors:\n" + [...new Set(errors)].slice(0, 8).join("\n"));
    app.exit(0);
  }, async (error) => {
    console.error(error.stack ?? error);
    writeFileSync("/shots/failed.png", (await win.webContents.capturePage()).toPNG());
    app.exit(1);
  }));
});

async function run(win) {
  const web = win.webContents;
  win.setSize(W, H);
  if (process.env.STUDIO_REFERENCE === "1") {
    // A background window can keep returning the previous frame after its DOM has changed.
    web.setBackgroundThrottling(false);
    win.show();
    win.focus();
  }
  const js = (code) => web.executeJavaScript(typeof code === "function" ? `(${code})()` : code);
  const find = (sel) => `Array.from(document.querySelectorAll(${JSON.stringify(sel)})).find(e => e.checkVisibility({visibilityProperty:true}))`;
  const ready = async (sel, ms = 8000) => { for (let t = 0; t < ms; t += 50) { if (await js(`!!${find(sel)}`)) return; await wait(50); } throw new Error("Missing " + sel); };
  const box = async (sel) => { await ready(sel); return js(`(() => { const e = ${find(sel)}; e.scrollIntoView({block:"nearest"}); const r = e.getBoundingClientRect(); return {x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2)} })()`); };
  const mouse = (type, p, extra = {}) => web.sendInputEvent({ type, ...p, ...extra });
  const hover = async (sel) => { mouse("mouseMove", await box(sel)); await wait(150); };
  const click = async (sel, button = "left") => { const p = await box(sel); mouse("mouseMove", p); mouse("mouseDown", p, { button, clickCount: 1 }); mouse("mouseUp", p, { button, clickCount: 1 }); await wait(250); };
  const key = async (keyCode, modifiers = []) => { for (const type of ["keyDown", ...((keyCode.length === 1 || keyCode === "Enter") && !modifiers.length ? ["char"] : []), "keyUp"]) web.sendInputEvent({ type, keyCode, modifiers }); await wait(120); };
  const type = async (text) => { await web.insertText(text); await wait(120); };
  const shot = async (name) => { await wait(350); writeFileSync(`/shots/${name}.png`, (await web.capturePage()).toPNG()); console.log("shot", name); };
  const menu = (command) => { web.send("klein:menu", command); return wait(300); };
  await ready("#workspace", 15000);
  await wait(700);
  console.log("booted in", Date.now() - t0, "ms");
  const { checkAccessibility, failures } = await require("./axe.cjs")(js);
  await require("./scenario.cjs")({ win, web, js, ready, click, hover, key, type, shot, menu, wait, box, checkAccessibility, failures, errors, stub, chats });
}
require("/work/dist/main.js");
