// Launched by machines.sh inside a disposable sandbox with no host profile.
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { setTimeout: wait } = require("node:timers/promises");
const { app, clipboard } = require("electron");

const dir = "/work/fixture";
const repo = "/home/test/klein";
const host = app.commandLine.hasSwitch("klein-session-host");
if (!host) {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(dir + "/test.txt", "original");
  // A disposable shell profile and sample repository for the interactive PTY.
  writeFileSync("/home/test/.bashrc", String.raw`PS1='\[\e[1;32m\]dev@\h\[\e[0m\] \[\e[1;34m\]\w\[\e[0m\] $ '` + "\n");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  mkdirSync(repo + "/src");
  mkdirSync(repo + "/tests");
  writeFileSync(repo + "/README.md", "# Klein\n");
  writeFileSync(repo + "/src/index.ts", [
    "const projects = [",
    '  { name: "desktop", pending: 2 },',
    '  { name: "server", pending: 1 },',
    "];",
    "",
    "function pendingBuilds(items: typeof projects) {",
    "  return items.reduce((total, item) => total + item.pending, 0);",
    "}",
    "",
    "console.log(pendingBuilds(projects));",
    "",
  ].join("\n"));
  writeFileSync(repo + "/tests/example.test.ts", "export {};\n");
  const now = Date.now();
  const project = { id: "alpha", path: dir, name: "Klein Demo", color: "blue", createdAt: now, lastOpenedAt: now };
  writeFileSync("/work/profile/workspace.json", JSON.stringify({
    version: 2, projects: [project], chats: [], servers: [],
    layout: { tabs: [{ id: "tab-1", projectId: "alpha", connectionId: "local" }], activeTabId: "tab-1" },
    settings: { theme: process.env.UI_THEME === "light" ? "light" : "dark", onboarded: true, checkpoints: false, generatedTitles: false, notifications: false },
  }));
}

app.once("browser-window-created", (_, win) => {
  win.webContents.on("console-message", (details) => {
    if (details.level === "error") console.error(details.message);
  });
  win.webContents.once("did-finish-load", () => {
    run(win).then(() => app.exit(0), (error) => {
      console.error(error);
      app.exit(1);
    });
  });
});

async function run(win) {
  const { startServer } = await import("@klein-kit/server");
  let hosting = true;
  const server = await startServer({ port: 0, machine: {
    allowCompute: () => hosting, directory: "/work/host", specialties: () => ["Builds", "Testing"],
  } });
  const web = win.webContents;
  const js = (code) => web.executeJavaScript(code);
  let accessibility;
  const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const click = (selector) => js(query(selector) + ".click()");
  const primary = ["Overview", "Terminal", "Screen", "Files", "Connections"];
  const pages = [...primary, "Background jobs", "Changes", "Compute", "Sharing", "Transfer", "Sites"];
  const page = async (name) => {
    const selector = primary.includes(name) ? ".mc-pages button" : ".menu [role=menuitemradio]";
    if (!primary.includes(name)) {
      await click(".mc-pages [aria-haspopup=menu]");
      await until(query(selector) + " != null");
    }
    await js(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(b => b.textContent === ${JSON.stringify(name)}).click()`);
    await until(query(".mc-pages [aria-current=page]") + "?.textContent === " + JSON.stringify(name));
  };
  const chooseMachine = async (index) => {
    await click(".mc-machine");
    await until(query(".select-menu") + " != null");
    await js(`document.querySelectorAll(".select-menu [role=option]")[${index}].click()`);
    await until(query(".select-menu") + " == null");
  };
  const fill = (selector, value) => js(`(() => {
    const el = ${query(selector)};
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles:true }));
  })()`);
  const capture = async (name) => {
    await wait(200);
    const img = await web.capturePage();
    writeFileSync("/work/shots/" + name + ".png", img.toPNG());
    if (name !== "failure") {
      await accessibility.checkAccessibility(name, ".settings-page");
      assert.equal(await js('document.querySelectorAll("[role=dialog]").length'), 1, "Settings is the only dialog");
      assert.equal(await js('document.querySelector(".settings-content").dataset.section'), "machines");
      assert.deepEqual(await js(`[".mc-panel", ".workspace-scroll", ".settings-page .workspace-main"].filter(selector => {
        const region = document.querySelector(selector);
        // A row's hover shade reaches 8px past the text it lines up with.
        return region.scrollWidth > region.clientWidth + (selector === ".mc-panel" ? 8 : 1);
      })`), [], "Machine controls must fit at " + name);
    }
  };
  async function until(condition) {
    for (let i = 0; i < 120; i++) {
      if (await js(condition)) return;
      await wait(100);
    }
    const summary = await js('document.querySelector(".mc-panel")?.innerText ?? document.body.innerText.slice(0, 500)');
    await capture("failure");
    throw new Error("Timed out waiting for " + condition + "\n" + summary);
  }
  // One control in the toolbar, there once a second computer is.
  const openMachines = async () => {
    await click(".toolbar-switcher");
    await js('Array.from(document.querySelectorAll(".toolbar .menu-item")).find(item => item.textContent.startsWith("Machine details")).click()');
  };
  try {
    win.setSize(1280, 850);
    await until(query(".toolbar") + " != null");
    accessibility = await require("./axe.cjs")(js);
    assert.equal(await js(query(".toolbar-switcher")), null, "One computer needs no computer control");
    await js('dispatchEvent(new CustomEvent("klein:machines-open", { detail: {} }))');
    await until(query(".mc-stat") + " != null");
    await until(query(".mc-activity") + '?.textContent.includes("No task limit")');
    await page("Connections");
    await until(query(".server-code-input") + " != null");
    await capture("connections-empty");
    await click('.settings-page [aria-label="Close settings"]');
    await until(query(".settings-page") + " == null");
    const connected = await js("window.klein.addServer(" + JSON.stringify({ label: "Build desktop", url: server.url, token: server.token }) + ")");
    // The fixture registered a server directly. Bootstrap the renderer again
    // so the connection list and machine snapshot describe the same hosts.
    const loaded = new Promise((resolve) => web.once("did-finish-load", resolve));
    web.reload();
    await loaded;
    accessibility = await require("./axe.cjs")(js);
    await until(query(".toolbar-switcher") + " != null");
    await until('window.klein.machines.call("refresh", {}).then((data) => data.machines[1]?.health?.compute === true)');
    await openMachines();
    await until(query(".mc-stat") + " != null");
    assert.equal(await js('document.querySelector(".section-link[aria-current]").textContent'), "Machines");
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".mc-pages button"), el => el.textContent)'), [...primary, "More"]);
    await capture("overview");
    await click(".mc-content .disclosure summary");
    await capture("capabilities");
    await chooseMachine(1);
    assert.equal(await js(query(".mc-machine") + ".textContent"), "Build desktop");
    await chooseMachine(0);
    await js('document.querySelector(".mc-pages [aria-current=page]").focus()');
    for (const keyCode of ["Right", "Right", "Right", "Right", "Space"]) {
      for (const type of ["keyDown", "keyUp"]) web.sendInputEvent({ type, keyCode });
    }
    await until('document.activeElement.textContent === "Connections" && document.querySelector(".server-list")');
    await until(query(".server-list") + '.innerText.includes("Build desktop")');
    assert.equal(await js(query(".server-code-input") + " == null"), true);
    const key = (keyCode, modifiers = []) => {
      for (const type of ["keyDown", "keyUp"]) web.sendInputEvent({ type, keyCode, modifiers });
    };
    const typeKeys = (text) => {
      for (const keyCode of text) {
        const modifiers = /[A-Z]/.test(keyCode) ? ["shift"] : [];
        for (const type of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type, keyCode, modifiers });
      }
    };
    const shell = query(".mc-terminal:not([hidden]) .xterm-helper-textarea");
    const screen = query(".mc-terminal:not([hidden]) .xterm-rows");
    const enter = async (command) => {
      await until("document.activeElement === " + shell);
      clipboard.writeText(command);
      key("V", ["control", "shift"]);
      // Clipboard delivery is asynchronous. Wait for Bash to echo the
      // command before sending Enter, even when a resize just happened.
      await expectOutput(command);
      key("Enter");
    };
    const expectOutput = (text) => until(screen + "?.textContent.includes(" + JSON.stringify(text) + ")");
    const active = async (count) => {
      for (let i = 0; i < 60 && server.machine.terminals.active !== count; i++) await wait(60);
      assert.equal(server.machine.terminals.active, count);
    };
    await fill(".settings-search-input", "interactive terminal");
    await until(query(".mc-pages [aria-current=page]") + '?.textContent === "Terminal"');
    assert.equal(await js(query(".xterm") + " == null"), true, "Search cannot start a terminal");
    await fill(".settings-search-input", "");
    await page("Connections");
    await click('[aria-label="Open terminal on Build desktop"]');
    await until(shell + '?.getAttribute("aria-label") === "Terminal on Build desktop"');
    await active(1);
    await expectOutput("build");
    await enter("uname -sm");
    await expectOutput("Linux");
    await enter("cd klein && pwd");
    await expectOutput("/home/test/klein");
    await enter("ls --color=always");
    await expectOutput("README.md");
    await enter("git -c color.ui=always status -sb");
    await expectOutput("##");
    await capture("terminal");
    // Exercise an actual alternate-screen TUI where the test host provides it.
    if (existsSync("/usr/bin/nvim")) {
      await enter("nvim -u NONE -n -i NONE '+set number laststatus=2' '+syntax on' src/index.ts");
      await expectOutput("function pendingBuilds");
      typeKeys("Go");
      await expectOutput("INSERT");
      clipboard.writeText('console.log("Build queue");');
      web.paste();
      await expectOutput("Build queue");
      await capture("terminal-editor");
      key("Escape");
      await wait(120);
      typeKeys("ZZ");
      await expectOutput("README.md");
      assert.match(readFileSync(repo + "/src/index.ts", "utf8"), /console.log\("Build queue"\)/);
      console.log("Neovim alternate screen, editing, Escape, save and shell restoration passed.");
    }
    await enter("stty size > /work/size; echo initial-$PWD");
    await expectOutput("initial-/home/test/klein");
    const dimensions = (file) => readFileSync(file, "utf8").trim().split(" ").map(Number);
    const initialSize = dimensions("/work/size");
    await click('[aria-label="Expand terminal"]');
    await capture("terminal-expanded");
    await enter("stty size > /work/expanded; echo expanded-$PWD");
    await expectOutput("expanded-/home/test/klein");
    const expanded = dimensions("/work/expanded");
    assert.ok(expanded[0] > initialSize[0] && expanded[1] > initialSize[1], "PTY resizes with the view");
    await click('[aria-label="Restore terminal size"]');
    await click('[aria-label="Clear terminal"]');
    await until(screen + '?.textContent.includes("README.md") === false');
    await enter("echo ready-$$; sleep 60");
    await until('/ready-[0-9]+/.test(' + screen + "?.textContent)");
    key("C", ["control"]);
    await enter("echo interrupted-$PWD");
    await expectOutput("interrupted-/home/test/klein");
    key("Escape");
    await wait(80);
    assert.ok(await js(query(".settings-page") + " != null"), "The shell receives Escape");
    key("C", ["control"]);
    key("Escape", ["shift"]);
    await until('document.activeElement.getAttribute("aria-label") === "Clear terminal"');
    await page("Files");
    await active(1);
    await page("Overview");
    await until(query(".mc-activity button") + '?.textContent.includes("Return to terminal")');
    await click(".mc-activity button");
    await enter("echo resumed-$PWD");
    await expectOutput("resumed-/home/test/klein");
    await chooseMachine(0);
    await until(shell + '?.getAttribute("aria-label") === "Terminal on This computer"');
    await until("document.activeElement === " + shell);
    typeKeys("erase");
    key("W", ["control"]);
    typeKeys("pwd");
    key("Enter");
    await expectOutput("/work/fixture");
    await active(1);
    await enter("exit 7");
    await until(query(".mc-terminal:not([hidden])") + '?.innerText.includes("Shell exited with code 7")');
    await page("Overview");
    assert.equal(await js(query(".mc-activity") + '.textContent.includes("Return to terminal")'), false);
    await page("Terminal");
    await click(".mc-terminal:not([hidden]) .primary");
    await until("document.activeElement === " + shell);
    await enter("echo restart-$PWD");
    await expectOutput("restart-/work/fixture");
    await click('.mc-terminal:not([hidden]) [aria-label="Close terminal"]');
    await until(shell + " == null");
    await chooseMachine(1);
    await expectOutput("resumed-/home/test/klein");
    await click('.mc-terminal:not([hidden]) [aria-label="Close terminal"]');
    await active(0);
    await chooseMachine(0);
    assert.equal(await js(query(".xterm") + " == null"), true, "A closed shell stays closed");
    await page("Connections");
    console.log("Local and paired terminals, resize, shell input, Ctrl+C, Escape, close, restart and tab switching passed.");
    hosting = false;
    await click('[aria-label="Open terminal on Build desktop"]');
    await until(query(".mc-terminal [role=alert]") + '?.textContent.includes("full-auto")');
    await active(0);
    await capture("terminal-disabled");
    hosting = true;
    await click(".mc-terminal .primary");
    await active(1);
    await expectOutput("build");
    await page("Connections");
    await click('.settings-page [aria-label="Close settings"]');
    await until(query(".settings-page") + " == null");
    await active(0);
    await openMachines();
    await until(query(".mc-stat") + " != null");
    await page("Connections");
    await capture("connections");
    await click(".mc-pages [aria-haspopup=menu]");
    await until(query(".menu [role=menuitemradio]") + " != null");
    await capture("more");
    key("Escape");
    await until(query(".menu") + " == null");
    await click('[aria-label="Actions for Build desktop"]');
    await until(query(".menu [role=menuitem]") + " != null");
    await capture("connection-actions");
    await click(".menu [role=menuitem]");
    await until(query(".server-form input") + '?.value === "Build desktop"');
    await capture("connection-edit");
    key("Escape");
    await until(query(".server-form") + " == null");
    console.log("Compute disabled, retry, Settings close and connection menus passed.");
    await click(".server-heading button");
    await until(query(".server-code-input") + " != null");
    await capture("add");
    await click(".settings-servers summary");
    await until(query(".settings-servers details") + ".open");
    await capture("manual");
    await click(".settings-servers summary");
    // Paste with Chromium's length limit in effect, using the isolated display's clipboard.
    await js(query(".server-code-input") + ".focus()");
    clipboard.writeText("klein://connect?url=wss%3A%2F%2F100.64.0.8%3A12199&token=example-only&name=Test&fp=1234");
    web.paste();
    await until(query(".settings-servers details") + ".open");
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".server-form input"), field => field.value)'),
      ["Test", "wss://100.64.0.8:12199", "example-only", "1234"]);
    assert.equal(await js(query(".server-code-input") + ".value"), "");
    assert.equal(await js("document.activeElement.value"), "wss://100.64.0.8:12199");
    await js('document.querySelector(".settings-search-input").focus()');
    await fill(".settings-search-input", "project sharing");
    await until(query(".mc-pages [aria-current=page]") + '?.textContent === "Sharing"');
    await fill(".settings-search-input", "pair code");
    await until(query(".server-code-input") + " != null");
    await fill(".settings-search-input", "manual setup");
    await until(query(".settings-servers details") + ".open");
    assert.ok(await js("document.activeElement === " + query(".settings-search-input")));
    await fill(".settings-search-input", "");
    await page("Sharing");
    await until(query(".mc-card input[type=checkbox]") + " != null");
    await click(".mc-card input[type=checkbox]");
    await until(query(".mc-card input[type=checkbox]") + "?.checked && !" + query(".mc-panel fieldset") + ".disabled");
    await capture("sharing");
    await click(".mc-content .disclosure summary");
    await capture("prepare");
    await page("Background jobs");
    await fill(".mc-panel form textarea", "cat test.txt && printf changed > test.txt");
    await fill(".mc-panel form select", connected.id);
    await until(query(".mc-preview") + '?.innerText.includes("Build desktop")');
    await chooseMachine(1);
    await chooseMachine(0);
    assert.equal(await js(query(".mc-panel form select") + ".value"), connected.id, "History cannot redirect a command");
    await capture("command");
    await click(".mc-content .disclosure summary");
    await capture("requirements");
    await click(".mc-content .disclosure summary");
    await click(".mc-panel button[type=submit]");
    await until(query(".mc-log") + '?.innerText === "original"');
    await capture("output");
    const job = await js('klein.machines.call("snapshot",{}).then(state => state.jobs[0].id)');
    await fill(".settings-search-input", "pair code");
    await until(query(".server-code-input") + " != null");
    web.send("klein:focus-tab", "machines:job:" + job);
    await until(query(".mc-log") + '?.innerText === "original"');
    assert.equal(await js(query(".settings-search-input") + ".value"), "");
    assert.equal(await js(query(".mc-panel form select") + ".value"), connected.id);
    await page("Changes");
    await until(query(".mc-card .mc-expand") + " != null");
    await click(".mc-card .mc-expand");
    await until(query(".mc-diff") + '?.innerText.includes("+changed")');
    await capture("review");
    assert.equal(readFileSync(dir + "/test.txt", "utf8"), "original");
    await click(".mc-panel .primary");
    const undo = 'Array.from(document.querySelectorAll(".mc-panel button:enabled")).find(b => b.textContent.includes("Undo last patch"))';
    await until(undo + ' && document.querySelector(".mc-card").innerText.includes("No changes to bring back")');
    assert.equal(readFileSync(dir + "/test.txt", "utf8"), "changed");
    await js(undo + ".click()");
    await until(query(".mc-diff") + '?.innerText.includes("+changed")');
    assert.equal(readFileSync(dir + "/test.txt", "utf8"), "original");
    await js('Array.from(document.querySelectorAll(".mc-panel button")).find(b => b.textContent.includes("Browse files")).click()');
    await until(query(".mc-file") + '?.textContent.includes("test.txt")');
    await click(".mc-file");
    await until(query(".mc-log") + '?.innerText === "changed"');
    await capture("files");
    await chooseMachine(0);
    await page("Compute");
    await until(query(".mc-content") + '?.getAttribute("aria-label") === "Compute"');
    await click(".mc-content .settings-row .btn.link");
    await until(query(".server-list") + " != null");
    assert.equal(await js('document.querySelectorAll("[role=dialog]").length'), 1);
    await page("Compute");
    win.setSize(790, 620);
    await capture("settings");
    assert.ok(await js('Array.from(document.querySelectorAll(".workspace-scroll,.settings-page .workspace-main,.workspace-nav")).every(n => n.scrollWidth <= n.clientWidth + 1)'));
    await click(".mc-content .disclosure summary");
    await js('document.querySelector(".mc-panel form").scrollIntoView({ block: "start" })');
    assert.equal(await js(query('.mc-panel form input[type="number"]') + ".placeholder"), "Unlimited");
    await capture("limits");
    web.setZoomFactor(2);
    await until(query(".section-picker") + " != null");
    for (const name of pages) {
      await click(".mc-pages");
      await until(query(".select-menu") + " != null");
      assert.equal(await js('document.querySelectorAll(".select-menu [role=option]").length'), pages.length);
      await js(`Array.from(document.querySelectorAll(".select-menu [role=option]")).find(b => b.textContent === ${JSON.stringify(name)}).click()`);
      await until(`document.querySelector('.mc-pages')?.textContent === ${JSON.stringify(name)}`);
      if (["Compute", "Sharing"].includes(name)) await click(".mc-content .disclosure summary");
      if (name === "Terminal") {
        await until("document.activeElement === " + shell);
        await enter("uname -sm");
        await expectOutput("Linux");
        await click('[aria-label="Expand terminal"]');
        await capture("zoom-expanded");
        await click('[aria-label="Restore terminal size"]');
      }
      await capture("zoom-" + name);
    }
    web.setZoomFactor(1);
    await click('.settings-page [aria-label="Close settings"]');
    await until(query(".settings-page") + " == null");
    const session = await js('klein.startSession({ projectId:"alpha", connectionId:"local", provider:"pi", mode:"ask" })');
    assert.equal(session.connectionId, "local");
    const chatId = JSON.stringify(session.chatId);
    const rid = JSON.stringify(connected.id);
    const sid = JSON.stringify(session.sessionId);
    await js(`klein.prompt(${sid},{text:"slow:1300",attachments:[]})`);
    await js(`klein.machines.call("move", {chatId:${chatId}, connectionId:${rid}, action:"after"})`);
    assert.ok(await js(`klein.machines.call("snapshot",{}).then(v => v.pending.some(p => p.chatId === ${chatId}))`));
    await until(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId})?.connectionId === ${rid})`);
    const moved = await js(`klein.startSession({chatId:${chatId}, projectId:"alpha", connectionId:${rid}, provider:"pi"})`);
    assert.equal(moved.chatId, session.chatId);
    assert.ok(moved.execution?.cwd && moved.cwd === moved.execution.cwd);
    assert.ok(moved.transcript.some((m) => m.text === "slept"));
    await js(`klein.prompt(${JSON.stringify(moved.sessionId)}, {text:"continue here",attachments:[]})`);
    await until(`klein.chatHistory(${chatId}).then(h => h.transcript.some(m => m.role === "assistant" && m.text.includes("continue here")))`);
    const fork = await js(`klein.machines.call("move", {chatId:${chatId}, connectionId:"local", action:"fork"})`);
    assert.notEqual(fork.chatId, session.chatId);
    assert.equal(fork.result.local, true);
    assert.ok(fork.result.transcript.some((m) => m.text === "slept"));
    const original = await js(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId}))`);
    assert.equal(original.connectionId, connected.id);
    console.log("Queued move, remote prompt and local fork passed.");
    // Keep the worker, transport and filesystem real. Simulate only the CPU
    // reading, without heating up the developer's computer during this test.
    const status = server.machine.status.bind(server.machine);
    server.machine.status = async () => ({ ...await status(), pressure: "overloaded", cpuPercent: 99, reasons: ["CPU 99%"] });
    await until('klein.machines.call("refresh",{}).then(s => s.machines[1]?.health?.cpuPercent === 99)');
    win.setSize(1280, 850);
    await js(`window.dispatchEvent(new CustomEvent("klein:machines-open", { detail: {
      id: ${rid}, projectId: "alpha", chatId: ${chatId}, section: "Overview"
    }}))`);
    await until(query(".mc-notice .primary") + '?.textContent.includes("Move chat after this turn")');
    const suggestion = await js(query(".mc-notice") + ".textContent");
    assert.match(suggestion, /Continue on this computer/);
    assert.doesNotMatch(suggestion, /CPU 99%/);
    await capture("load");
    await page("Transfer");
    await until(query(".workspace-scroll") + '?.textContent.includes("Move after turn")');
    await capture("transfer");
    await page("Overview");
    await until(query(".mc-notice .primary") + " != null");
    await click(".mc-notice .primary");
    await until(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId})?.connectionId === "local")`);
    const returned = await js(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId}))`);
    assert.ok(returned.execution && returned.execution.cwd !== dir && returned.execution.cwd !== fork.result.cwd);
    assert.equal(readFileSync(returned.execution.cwd + "/test.txt", "utf8"), "original");
    console.log("Overload suggestion moved the original chat into a separate local copy.");
    assert.deepEqual(accessibility.failures, [], "Accessibility issues were detected");
    console.log("Machines UI passed on Electron with a loopback server.");
  } finally { await server.close(); }
}

import("./fake.mjs").then(async ({ installFakeProvider, setModelSupport }) => {
  installFakeProvider();
  setModelSupport(true);
  return import("./dist/main.js");
}).catch((error) => { console.error(error); app.exit(1); });
