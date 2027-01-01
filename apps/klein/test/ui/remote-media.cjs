// Launched by machines.sh inside a disposable sandbox with no host profile.
// A chat on a paired computer shows the images its agent reads, and the
// picture and page it puts under its reply. Their files are only there.
const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

// Outside the project, where agents tend to keep screenshots.
const shots = "/home/test/shots";
const project = "/home/test/harbor";
const PICTURE = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
if (!app.commandLine.hasSwitch("klein-session-host")) {
  for (const dir of [shots, project, "/work/fixture"]) mkdirSync(dir, { recursive: true });
  const now = Date.now();
  writeFileSync("/work/profile/workspace.json", JSON.stringify({
    version: 2, projects: [{ id: "alpha", path: "/work/fixture", name: "Klein Demo", color: "blue", createdAt: now, lastOpenedAt: now }], chats: [], servers: [],
    layout: { tabs: [{ id: "tab-1", projectId: "alpha", connectionId: "local" }], activeTabId: "tab-1" },
    settings: { theme: process.env.UI_THEME === "light" ? "light" : "dark", onboarded: true, checkpoints: false, generatedTitles: false, notifications: false },
  }));
}

/** A sample picture, drawn here so the test needs no file of its own. */
async function draw(title, from, to) {
  const window = new BrowserWindow({ show: false, width: 960, height: 600, webPreferences: { offscreen: true } });
  const html = `<body style="margin:0;height:100vh;display:grid;place-items:center;font:600 64px sans-serif;color:#fff;background:linear-gradient(135deg,${from},${to})">${title}</body>`;
  await window.loadURL("data:text/html," + encodeURIComponent(html));
  await wait(300);
  const png = (await window.webContents.capturePage()).toPNG();
  window.destroy();
  assert.ok(png.length > 1000);
  return png;
}

/** An agent on the other computer: "look" reads screenshots and goes on working, "show" puts media under its reply. */
async function installAgent() {
  const { BaseSession, registerAdapter } = await import("@klein-kit/core");
  const yes = "native";
  const capabilities = {
    fileInput: yes, imageInput: yes, modelDiscovery: "none", checklist: yes, permissionCallback: yes, permissionModes: yes, resume: yes,
    subagents: "none", reasoningControls: "none", usage: yes, reasoningStream: "none", interrupt: yes, mcp: "none", midSessionModelChange: "none", steering: "emulated",
  };
  let finish = () => undefined;
  class Agent extends BaseSession {
    #calls = 0;
    constructor(options) {
      super("pi", capabilities, options);
      this.emit({ type: "session.started", nativeSessionId: options.resume ?? "agent-1", model: "fake-1" });
    }
    #tool(turnId, name, kind, input, output) {
      const id = `call-${turnId}-${++this.#calls}`;
      this.emit({ type: "tool.started", tool: { id, name, kind, input }, turnId });
      this.emit({ type: "tool.output", toolId: id, chunk: output, turnId });
      this.emit({ type: "tool.completed", toolId: id, outcome: "success", turnId });
    }
    // The turn's media goes with its result, as Klein puts it there on the computer that hosts the chat.
    emit(event) {
      super.emit(event.type === "turn.completed" && this.media ? { ...event, result: { ...event.result, media: this.media } } : event);
    }
    async sendNative(input, _options, turnId) {
      const text = typeof input === "string" ? input : input.map((part) => part.text ?? "").join(" ");
      const say = (words) => this.emit({ type: "message.completed", text: words, turnId });
      this.media = undefined;
      if (text.includes("harbor page")) {
        say("I'll check how it looks.");
        for (const name of ["day.png", "night.png", "gone.png"]) this.#tool(turnId, "Read", "file_read", { file_path: join(shots, name) }, "[image]");
        await new Promise((resolve) => { finish = resolve; });
        say("Both themes look right.");
      } else {
        this.#tool(turnId, "mcp__klein-visualize__show_media", "mcp", { source: "poster.png", title: "Harbor poster" },
          `Shown to the user under your reply.\nklein-media: ${JSON.stringify({ id: PICTURE, title: "Harbor poster", caption: "", kind: "image", source: `klein-media://files/${PICTURE}` })}`);
        this.#tool(turnId, "mcp__klein-visualize__show_visualization", "mcp", { title: "Visitors", html: "" }, `klein-visualization: ${PAGE}`);
        this.media = [PICTURE, PAGE].map((id) => ({ id, title: "", kind: id === PAGE ? "page" : "image", source: "", caption: "" }));
        say("Here is the poster, with the visitors by month.");
      }
      this.completeTurn();
    }
    async respondNative() {}
    async interruptNative() { finish(); }
    async closeNative() { finish(); }
    raw() { return {}; }
  }
  const create = async (options) => new Agent(options);
  registerAdapter("pi", async () => ({ id: "pi", capabilities, detect: async () => ({ provider: "pi", installed: true, version: "fake" }), createSession: create }));
  return () => finish();
}

app.once("browser-window-created", (_, win) => {
  win.webContents.on("console-message", (details) => { if (details.level === "error") console.error(details.message); });
  win.webContents.once("did-finish-load", () => run(win).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); }));
});

async function run(win) {
  const finishTurn = await installAgent();
  const day = await draw("Harbor, by day", "#3a7bd5", "#9bd1f5");
  const night = await draw("Harbor, by night", "#141e30", "#35577d");
  writeFileSync(join(shots, "day.png"), day);
  writeFileSync(join(shots, "night.png"), night);
  // As the other computer's Klein sends a page: made ready for its frame.
  const { portablePage } = await import("./viz-frame.mjs");
  const bars = [40, 65, 90, 130, 155, 120].map((n) => `<i style="flex:1;border-radius:6px 6px 0 0;background:#3a7bd5;height:${n}px"></i>`).join("");
  const page = portablePage(`<h3>Visitors by month</h3><div style="display:flex;gap:8px;align-items:end;height:160px">${bars}</div>`);
  const { startServer } = await import("@klein-kit/server");
  let sharing = true;
  const served = [];
  const server = await startServer({
    port: 0,
    machine: { allowCompute: () => sharing, directory: "/work/host" },
    media: async (id) => {
      served.push(id);
      return id === PICTURE ? new Response(day, { headers: { "content-type": "image/png" } })
        : new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  const web = win.webContents;
  const js = (code) => web.executeJavaScript(code);
  const capture = async (name) => { await wait(400); writeFileSync(`/work/shots/${name}.png`, (await web.capturePage()).toPNG()); };
  const until = async (condition) => {
    for (let i = 0; i < 120; i++) { 
      if (await js(condition)) return;
      if (await js('document.body.innerText.includes("Klein ran into a problem")')) break;
      await wait(100);
    }
    await capture("failure");
    throw new Error("Timed out waiting for " + condition + "\n" + await js("document.body.innerText.slice(-900)"));
  };
  const loaded = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((img) => img.complete && img.naturalWidth > 0).length`;
  try {
    win.setSize(1120, 900);
    await until('document.querySelector(".toolbar") != null');
    const accessibility = await require("./axe.cjs")(js);
    const connection = await js(`klein.addServer(${JSON.stringify({ label: "Build desktop", url: server.url, token: server.token })})`);
    const remote = JSON.stringify(connection.id);
    await until(`klein.addRemoteProject(${remote}, ${JSON.stringify(project)}).then(() => true, () => false)`);
    const folder = await js(`klein.addRemoteProject(${remote}, ${JSON.stringify(project)})`);
    /** Starts a chat there, and opens it once its first message has put it in the list. */
    const open = async (text) => {
      const session = await js(`klein.startSession({ projectId: ${JSON.stringify(folder.id)}, connectionId: ${remote}, provider: "pi", mode: "ask" })`);
      const say = (words) => js(`klein.prompt(${JSON.stringify(session.sessionId)}, { text: ${JSON.stringify(words)}, attachments: [] })`);
      await say(text);
      const find = `klein.listChats().then((chats) => chats.find((chat) => chat.id === ${JSON.stringify(session.chatId)}))`;
      await until(`${find}.then((chat) => chat !== undefined)`);
      win.webContents.send("klein:open-chat", { chat: await js(find), project: folder });
      return say;
    };

    /** Unfolds what the agent did, down to its three reads. */
    const openWork = async () => {
      const folds = '[...document.querySelectorAll(".turnwork-head[aria-expanded=false], .turnwork-body .workgroup-head[aria-expanded=false]")].filter((head) => head.checkVisibility())';
      await until(`${folds}.length > 0`);
      await until(`(${folds}[0]?.click(), document.querySelectorAll(".work-entry").length >= 3)`);
    };

    const ask = await open("Look at the harbor page in both themes.");
    // While the turn runs: the rows of what it read open to the images themselves.
    await openWork();
    for (const name of ["day.png", "night.png"]) {
      await js(`[...document.querySelectorAll(".work-entry")].find((row) => row.textContent.includes(${JSON.stringify(name)})).querySelector("button").click()`);
    }
    await until(loaded(".work-entry-image img") + " === 2");
    assert.ok(!(await js('[...document.querySelectorAll(".tool-output")].some((output) => output.textContent.trim() === "[image]")')), "A picture replaces its placeholder");
    await capture("reading");
    finishTurn();
    // Afterwards: under the reply, without one that isn't there.
    await until(loaded(".image-board img") + " === 2");
    assert.equal(await js('document.querySelectorAll(".image-board-gone").length'), 0);
    await capture("read");

    await ask("Show me the poster and the visitors.");
    await until(loaded(".media-card img") + " === 1");
    await until('parseInt(document.querySelector(".viz-board iframe")?.style.height) > 180');
    await js('document.querySelector(".viz-board").scrollIntoView({ block: "center" })');
    await capture("shown");
    await accessibility.checkAccessibility("shown", ".viz-board");
    assert.deepEqual(accessibility.failures, []);
    assert.deepEqual([...served].sort(), [PICTURE, PAGE], "Each is fetched once");

    // A computer that allows chats only: no pictures, and nothing that looks broken.
    sharing = false;
    await open("Look at the harbor page again.");
    await openWork();
    finishTurn();
    await until('document.body.innerText.includes("Both themes look right.")');
    await wait(500);
    assert.equal(await js('[...document.querySelectorAll(".image-board")].filter((board) => board.checkVisibility()).length'), 0);
    await capture("not-shared");
    console.log("Images read, pictures and pages shown on a paired computer passed.");
  } finally {
    await server.close();
  }
}

import("./dist/main.js").catch((error) => { console.error(error); app.exit(1); });
