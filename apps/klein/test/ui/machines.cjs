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
  writeFileSync(dir + "/.gitignore", "data.json\n");
  writeFileSync(dir + "/data.json", "{}");
  writeFileSync(dir + "/.env", "KEY=example");
  execFileSync("git", ["add", "test.txt", ".gitignore"], { cwd: dir });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "start"], { cwd: dir });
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
    remoteControl: true,
  }));
  // Records from when Machines had eleven pages.
  writeFileSync("/work/profile/machines.json", JSON.stringify({
    settings: {
      hostCompute: false, notifications: true, target: "auto", budget: { maxTasks: 1, maxCpu: 1, idleOnly: true, specialties: ["builds"] },
      projects: { alpha: { shareWith: [], trusted: {}, extras: ["data.json"], setup: "echo ready > made-there" } }, chats: {}, wake: {},
    },
    jobs: [], workspaces: [], pending: [], history: {},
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
    allowCompute: () => hosting, directory: "/work/host", specialties: () => [],
  } });
  const url = server.url;
  const web = win.webContents;
  const js = (code) => web.executeJavaScript(code);
  let accessibility;
  const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const click = (selector) => js(query(selector) + ".click()");
  const labeled = (name) => '[aria-label="' + name + '"]';
  const button = (name, scope = "body") => `Array.from(${query(scope)}?.querySelectorAll("button") ?? []).find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const press = async (name, scope) => {
    await until(button(name, scope) + "?.disabled === false");
    await js(button(name, scope) + ".click()");
  };
  const fill = (selector, value) => js(`(() => {
    const el = ${query(selector)};
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles:true }));
  })()`);
  const capture = async (name, place = "machines") => {
    await wait(200);
    const img = await web.capturePage();
    writeFileSync("/work/shots/" + name + ".png", img.toPNG());
    if (name !== "failure") {
      if (place !== "machines") return accessibility.checkAccessibility(name, place);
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
  const openMachines = async () => {
    await js('dispatchEvent(new CustomEvent("klein:machines-open", { detail: {} }))');
    await until(query(".server-list .server-meta") + '?.textContent.startsWith("Ready")');
  };
  const closeSettings = async () => {
    await click('.settings-page [aria-label="Close settings"]');
    await until(query(".settings-page") + " == null");
  };
  try {
    win.setSize(1280, 850);
    await until(query(".toolbar") + " != null");
    accessibility = await require("./axe.cjs")(js);
    assert.equal(await js(query(".toolbar-switcher")), null, "One computer needs no computer control");
    // The files and command that copies on other computers once had are the project's worktree setup now.
    const setupNow = () => js('klein.projectSetup("alpha").then(info => info.custom)');
    assert.deepEqual(await setupNow(), { copy: [".env*", "/data.json"], command: "echo ready > made-there" });
    // One control for a worktree, off by default.
    await until(button("No worktree") + " != null");
    await press("No worktree");
    await until(button("Worktree") + '?.getAttribute("aria-pressed") === "true"');
    await capture("composer-worktree", ".composer-tray");
    await press("Worktree");
    await until(button("No worktree") + " != null");
    await openMachines();
    // The profile is from an older Klein: only the screen was allowed, which none of the three choices is.
    await until(query('.mc-panel [aria-haspopup="listbox"]') + '?.textContent === "As set before"');
    assert.match(await js(query(".mc-panel") + ".innerText"), /Set before: chat, see and control the screen/);
    await capture("alone");
    await click('.mc-panel [aria-haspopup="listbox"]');
    await until(query(".select-menu") + " != null");
    await js('Array.from(document.querySelectorAll(".select-menu [role=option]")).find(o => o.textContent === "Chat").click()');
    await until(query('.mc-panel [aria-haspopup="listbox"]') + '?.textContent === "Chat"');
    assert.deepEqual(await js("klein.remote.overview().then(o => o.access)"), { work: false, screen: false, agents: false });

    // Pair with a second Klein server on this computer, the way a person does.
    await click(".settings-servers summary");
    await until(query(".settings-servers details") + ".open");
    await fill(".server-form label:nth-of-type(1) input", "Build desktop");
    await js('document.querySelectorAll(".server-form input")[1].focus()');
    await js(`(() => {
      const [, address, token] = document.querySelectorAll(".server-form input");
      const set = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); };
      set(address, ${JSON.stringify(url)});
      set(token, ${JSON.stringify(server.token)});
    })()`);
    await click(".server-form [type=submit]");
    await until(query(labeled("Open terminal on Build desktop")) + " != null");
    await until('[...document.querySelectorAll(".server-meta")].filter(e => e.textContent.startsWith("Ready")).length === 2');
    const connected = await js('klein.machines.call("snapshot", {}).then(v => v.machines[1].connection)');
    assert.deepEqual(await js('Array.from(document.querySelectorAll(".server-list .server-label"), e => e.textContent)'), ["This computer", "Build desktop"]);
    assert.equal(await js(query(".toolbar-switcher") + " != null"), true);
    await capture("paired");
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
    await fill(".settings-search-input", "terminal");
    await until(query('.section-link[aria-current="page"]') + "?.textContent != null");
    assert.equal(await js(query(".xterm") + " == null"), true, "Search cannot start a terminal");
    await fill(".settings-search-input", "");
    await openMachines();
    await click(labeled("Open terminal on Build desktop"));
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
    await click(labeled("Close terminal"));
    await active(0);
    await until(query(".server-list") + " != null");
    await press("Open terminal");
    await until(shell + '?.getAttribute("aria-label") === "Terminal on This computer"');
    await until("document.activeElement === " + shell);
    typeKeys("erase");
    key("W", ["control"]);
    typeKeys("pwd");
    key("Enter");
    await expectOutput("/home/test");
    await enter("exit 7");
    await until(query(".mc-terminal") + '?.innerText.includes("Shell exited with code 7")');
    await click(".mc-terminal .primary");
    await until("document.activeElement === " + shell);
    await enter("echo restart-$PWD");
    await expectOutput("restart-/home/test");
    await click(labeled("Close terminal"));
    await until(shell + " == null");
    console.log("Local and paired terminals, resize, shell input, Ctrl+C, Escape, close and restart passed.");
    // What the other computer allows is decided there, and its row says so.
    hosting = false;
    await until('klein.machines.call("refresh", {}).then(v => v.machines[1].health?.compute === false)');
    await until('document.querySelectorAll(".server-meta")[1]?.textContent.includes("allows chats only")');
    await click(labeled("Open terminal on Build desktop"));
    await until(query(".server-row [role=alert]") + '?.textContent.includes("allows chats only")');
    await active(0);
    await capture("chats-only");
    hosting = true;
    await until('klein.machines.call("refresh", {}).then(v => v.machines[1].health?.compute === true)');
    await click(labeled("Open terminal on Build desktop"));
    await active(1);
    await expectOutput("build");
    await closeSettings();
    await active(0);
    await openMachines();
    await click(labeled("Open screen of Build desktop"));
    await until(query(".server-row [role=alert]") + '?.textContent.includes("doesn’t offer its screen")');
    await click('[aria-label="Actions for Build desktop"]');
    await until(query(".menu [role=menuitem]") + " != null");
    await capture("connection-actions");
    await click(".menu [role=menuitem]");
    await until(query(".server-form input") + '?.value === "Build desktop"');
    await capture("connection-edit");
    key("Escape");
    await until(query(".server-form") + " == null");
    console.log("Chats only, screen refusal, Settings close and row menus passed.");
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
    await fill(".settings-search-input", "pair code");
    await until(query(".server-code-input") + " != null");
    await fill(".settings-search-input", "manual setup");
    await until(query(".settings-servers details") + ".open");
    assert.ok(await js("document.activeElement === " + query(".settings-search-input")));
    await fill(".settings-search-input", "");
    await openMachines();
    win.setSize(790, 620);
    await capture("narrow");
    web.setZoomFactor(2);
    await until(query(".section-picker") + " != null");
    await capture("zoom");
    await click(labeled("Open terminal on Build desktop"));
    await until("document.activeElement === " + shell);
    await enter("uname -sm");
    await expectOutput("Linux");
    await click(labeled("Expand terminal"));
    await capture("zoom-expanded");
    web.setZoomFactor(1);
    win.setSize(1280, 850);
    await closeSettings();
    const session = await js('klein.startSession({ projectId:"alpha", connectionId:"local", provider:"pi", mode:"ask" })');
    assert.equal(session.connectionId, "local");
    const chatId = JSON.stringify(session.chatId);
    const rid = JSON.stringify(connected.id);
    const sid = JSON.stringify(session.sessionId);
    await js(`klein.prompt(${sid},{text:"slow:1300",attachments:[]})`);
    await js(`klein.machines.call("move", {chatId:${chatId}, connectionId:${rid}, action:"after"})`);
    assert.ok(await js(`klein.machines.call("snapshot",{}).then(v => v.pending.some(p => p.chatId === ${chatId}))`));
    await until(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId})?.connectionId === ${rid})`);
    // Moved without a tab, it says how its worktree was set up once somebody opens it.
    const listed = await js(`Promise.all([klein.listChats(), klein.bootstrap()]).then(([chats, { projects }]) => ({
      chat: chats.find(c => c.id === ${chatId}), project: projects.find(p => p.id === "alpha"),
    }))`);
    win.webContents.send("klein:open-chat", listed);
    await until(button("Send", ".notice:has(.btn)") + " != null");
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

    // Its worktree there was set up as the project says.
    await until(`klein.machines.call("snapshot",{}).then(v => v.jobs.some(j => j.setup && j.chatId === ${chatId} && j.summary?.status === "completed"))`);
    assert.equal(readFileSync(moved.cwd + "/data.json", "utf8"), "{}");
    assert.equal(readFileSync(moved.cwd + "/made-there", "utf8"), "ready\n");
    assert.ok(!existsSync(moved.cwd + "/.env"), "Secrets wait for an answer");

    // The moved chat's side panel works on the other computer.
    writeFileSync(moved.cwd + "/test.txt", "changed there");
    await until('document.body.innerText.includes("continue here")');
    // The question comes once, with the setup's own outcome in the same notice.
    await until(button("Send", ".notice:has(.btn)") + " != null");
    await until('document.body.innerText.includes("Set up with “echo ready > made-there”.")');
    await capture("secrets", ".notice:has(.btn)");
    // A narrow window still shows the whole question.
    win.setSize(620, 760);
    await until("innerWidth < 800 && " + query(".notice[data-asks] .folded") + " != null");
    await wait(300);
    assert.equal(await js(query(".notice[data-asks] .folded") + ".dataset.folded"), "measuring");
    await js(query(".notice[data-asks]") + '.scrollIntoView({ block: "center" })');
    await capture("secrets-narrow", ".notice[data-asks]");
    win.setSize(1280, 850);
    await until("innerWidth > 1000");
    await press("Send", ".notice:has(.btn)");
    await until('document.body.innerText.includes("Sent .env to Build desktop.")');
    assert.equal(readFileSync(moved.cwd + "/.env", "utf8"), "KEY=example");
    await press("Output", ".notice:has(.btn)");
    await until(query(".remote-job .mc-log") + " != null");
    await capture("setup-output", "[role=dialog]");
    key("Escape");
    await until(query(".remote-job") + " == null");
    const panel = async (kind) => {
      const option = `Array.from(document.querySelectorAll(".launcher-row")).find(b => b.textContent.startsWith(${JSON.stringify(kind)}))`;
      if (await js(option + " == null")) await click('.side-panel [aria-label="Open in panel"]');
      await until(option + " != null");
      await js(option + ".click()");
    };
    await js(`document.querySelector('[aria-label="Show side panel"]').click()`);
    await panel("Files");
    const file = 'Array.from(document.querySelectorAll(".remote-pane .mc-file")).find(b => b.textContent.includes("test.txt"))';
    await until(file + " != null");
    await js(file + ".click()");
    await until(query(".remote-pane .mc-log") + '?.innerText === "changed there"');
    await capture("panel-files", ".side-panel");
    await panel("Changes");
    const changed = 'Array.from(document.querySelectorAll(".review .file-diff-name"), e => e.textContent).includes("test.txt")';
    await until(changed);
    await accessibility.checkAccessibility("panel-changes", ".side-panel");
    await js('Array.from(document.querySelectorAll(".review .file-diff-toggle")).find(b => b.textContent.includes("test.txt")).click()');
    await until(query(".review .diff") + '?.innerText.includes("changed there")');
    await capture("panel-changes", ".review-worktree");
    assert.equal(readFileSync(dir + "/test.txt", "utf8"), "original");
    await press("Apply here", ".review");
    await until(button("Undo", ".review") + "?.disabled === false");
    assert.equal(readFileSync(dir + "/test.txt", "utf8"), "changed there");
    await press("Undo", ".review");
    await until('document.querySelector(".review")?.innerText.includes("Undone.")');
    await until(changed);
    assert.equal(readFileSync(dir + "/test.txt", "utf8"), "original");
    await panel("Terminal");
    await until(query(".side-panel .xterm-helper-textarea") + " != null");
    await active(1);
    await js(query(".side-panel .xterm-helper-textarea") + ".focus()");
    assert.ok(await js(query(".side-panel .panel-terminal") + ".clientHeight > 500"));
    typeKeys("echo there-$((40+2))");
    key("Enter");
    await until(query(".side-panel .xterm-rows") + '?.textContent.includes("there-42")');
    await until(query(".side-panel .xterm-rows") + "?.textContent.replace(/\\s/g, \"\").includes(" + JSON.stringify(moved.cwd.split("/").at(-1)) + ")");
    await capture("panel-terminal", ".side-panel");
    console.log("Files, changes with apply and undo, and a terminal in the chat's side panel passed.");

    // The project's settings: one setup for every computer, and a way to be asked again.
    await click('#chats-sidebar [aria-label="Search chats"]');
    await until(query(".palette input") + " != null");
    await fill(".palette input", "project settings");
    await until('Array.from(document.querySelectorAll(".palette [role=option]")).some(o => /project settings/i.test(o.textContent))');
    await js('Array.from(document.querySelectorAll(".palette [role=option]")).find(o => /project settings/i.test(o.textContent)).click()');
    await until(button("Ask again", ".project-settings") + " != null");
    await until(query('.project-settings input[placeholder^="Nothing runs"]') + '?.value === "echo ready > made-there"');
    await js(button("Ask again", ".project-settings") + ".scrollIntoView({ block: 'end' })");
    await capture("project-settings", ".project-settings");
    await press("Ask again", ".project-settings");
    await press("Save", ".project-settings");
    await until(query(".project-settings") + " == null");
    assert.deepEqual(await js('klein.machines.call("snapshot", {}).then(v => v.settings.secrets)'), { alpha: {} });

    // The same control starts a chat in a worktree of a folder on the other computer.
    await js(`Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim().startsWith("New chat") || b.ariaLabel === "New chat").click()`);
    await until(query('.composer-tray [aria-label^="Computer"], .composer-tray [title="This computer"]') + " != null");
    await click('.composer-tray [aria-label^="Computer"], .composer-tray [title="This computer"]');
    await until('Array.from(document.querySelectorAll("[role=option], .mode-option")).some(o => o.textContent.includes("Build desktop"))');
    await js('Array.from(document.querySelectorAll("[role=option], .mode-option")).find(o => o.textContent.includes("Build desktop")).click()');
    await until(query('[data-path="/home/test/klein"]') + " != null");
    await click('[data-path="/home/test/klein"]');
    await press("Open “klein”", "[role=dialog]");
    await press("No worktree", ".composer-tray");
    await until(button("Worktree", ".composer-tray") + " != null");
    await capture("composer-remote", ".composer-tray");

    // Moving it back is a small dialog, and nothing moves before a click.
    await js(`dispatchEvent(new CustomEvent("klein:move-chat", { detail: ${chatId} }))`);
    await until(query(labeled("Move to This computer")) + "?.disabled === false");
    await capture("move", "[role=dialog]");
    await click(labeled("Move to This computer"));
    await until(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId})?.connectionId === "local")`);
    await until(query(".move-chat") + " == null");
    const returned = await js(`klein.listChats().then(chats => chats.find(c => c.id === ${chatId}))`);
    assert.ok(returned.execution && returned.execution.cwd !== dir && returned.execution.cwd !== fork.result.cwd);
    assert.equal(readFileSync(returned.execution.cwd + "/test.txt", "utf8"), "changed there");
    console.log("Moved back through the dialog, with its files.");
    assert.deepEqual(accessibility.failures, [], "Accessibility issues were detected");
    console.log("Machines UI passed on Electron with a loopback server.");
  } finally { await server.close(); }
}

import("./fake.mjs").then(async ({ installFakeProvider, setModelSupport }) => {
  installFakeProvider();
  setModelSupport(true);
  return import("./dist/main.js");
}).catch((error) => { console.error(error); app.exit(1); });
