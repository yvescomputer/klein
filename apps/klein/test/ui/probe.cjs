// Runs only inside run.sh's disposable Electron process.
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { app, clipboard, ipcMain, nativeImage, shell } = require("electron");
const { chats, settings, layout, projects } = require("/work/profile/workspace.json");

function stub(channel, handler) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (...args) => ({ ok: true, value: await handler(...args) }));
}

app.once("browser-window-created", (_, win) => {
  const wallpaper = nativeImage.createFromBitmap(Buffer.from([80, 100, 180, 255]), { width: 1, height: 1 });
  stub("backdrops:search", () => ({ wallpapers: [], lastPage: 1 }));
  stub("backdrops:list", () => [{ id: "test-image", thumb: wallpaper.toDataURL(), savedAt: 1 }]);
  stub("backdrops:read", () => wallpaper.toPNG());
  stub("mobile:pairing", () => ({
    routes: [{ label: "Tailscale", url: "wss://example.invalid/ws", payload: "test-only" }],
    token: "example-only".repeat(4),
    fingerprint: "0".repeat(64),
    pairCode: { code: "ABCDE-FGHIJ", expiresAt: Date.now() + 60_000 },
  }));
  const models = [
    { id: "gpt-6.3-astra", displayName: "GPT-6.3 Astra", isDefault: true },
    { id: "claude-sonnet", displayName: "Sonnet", description: "For everyday tasks" },
    { id: "gemini-pro", displayName: "Gemini Pro" },
    ...Array.from({ length: 8 }, (_, i) => ({ id: "sample-" + i, displayName: "Sample " + i })),
  ].map(model => ({ ...model, reasoningEfforts: ["low", "medium", "high", "xhigh", "max"], defaultReasoningEffort: "medium" }));
  stub("session:list-models", () => models);
  stub("providers:models", () => ({ models, modelChangeSupported: true, effortSupported: true }));
  stub("session:start", (_, request) => ({
    ...request, ...chats.find(c => c.id === request.chatId),
    sessionId: "test-" + request.chatId, cwd: "/work", local: true,
    modelChangeSupported: true, modelDiscoverySupported: true,
    attachmentsSupported: true, effortSupported: true, steering: "native", joinsTurns: true,
  }));
  win.webContents.once("did-finish-load", () => {
    run(win).then(() => app.exit(0), error => {
      console.error(error);
      app.exit(1);
    });
  });
});

async function run(win) {
  const web = win.webContents;
  // A dead page answers nothing: say so now rather than at the outer timeout.
  web.once("render-process-gone", (_, details) => {
    console.error("The page crashed:", details.reason, details.exitCode);
    app.exit(1);
  });
  const js = code => web.executeJavaScript(code);
  const { checkAccessibility, failures } = await require("./axe.cjs")(js);
  const visible = selector => `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e => e.checkVisibility())`;
  async function ready(selector) {
    for (let i = 0; i < 100; i++) {
      if (await js(`!!${visible(selector)}`)) return;
      await wait(100);
    }
    writeFileSync("/work/shots/missing.png", (await web.capturePage()).toPNG());
    throw new Error("Missing " + selector);
  }
  async function key(keyCode, modifiers = []) {
    // Native buttons activate on Enter's keypress. Include the character
    // event that Chromium normally receives between keydown and keyup.
    const char = (keyCode.length === 1 || keyCode === "Enter") && !modifiers.length;
    for (const type of ["keyDown", ...(char ? ["char"] : []), "keyUp"]) {
      web.sendInputEvent({ type, keyCode, modifiers });
    }
    await wait(150);
  }
  async function capture(name, selector) {
    await ready(selector);
    await wait(300);
    const image = await web.capturePage();
    writeFileSync(`/work/shots/${name}.png`, image.toPNG());
    const bounds = await js(`(() => {
      const element = ${visible(selector)};
      const r = element.getBoundingClientRect();
      return { left: r.left, right: innerWidth-r.right, top: r.top, bottom: innerHeight-r.bottom,
        overflow: element.scrollWidth-element.clientWidth };
    })()`);
    if ([".tray-menu", ".choices"].includes(selector)) {
      const uncovered = await js(`(() => {
        const menu = ${visible(selector)};
        const r = menu.getBoundingClientRect();
        return [16, r.height / 2, r.height - 16].every(y =>
          menu.contains(document.elementFromPoint(r.left + r.width / 2, r.top + y)));
      })()`);
      assert.ok(uncovered, name + " is covered");
    }
    if (["empty", "model", "level", "permission", "search", "settings", "help", "chat-menu", "new-chat", "computers", "chat-actions", "folders", "connections", "usage"].includes(name)) {
      await checkAccessibility(name, name === "empty" ? "body" : selector);
    }
    console.log(name, JSON.stringify(bounds));
    assert.ok(Object.values(bounds).every(n => n >= -1) && bounds.overflow <= 1, name);
    return image;
  }
  async function checkCaret(name) {
    const image = await capture(name, ".cm-focused");
    const metrics = await js(`(() => {
      const editor = document.querySelector(".cm-focused");
      const rect = selector => editor.querySelector(selector).getBoundingClientRect();
      const view = rect(".cm-scroller"), caret = rect(".cm-cursor");
      const toolbar = editor.closest(".pearl").querySelector(".pearl-controls");
      const mode = editor.closest(".pearl").querySelector(".composer-vim-mode").getBoundingClientRect();
      return { x: Math.round(caret.left), y: Math.round(caret.top + caret.height / 2),
        top: caret.top-view.top, bottom: view.bottom-caret.bottom,
        left: caret.left-view.left, right: view.right-caret.right, width: caret.width,
        height: caret.height, gap: mode.left-view.right, overflow: toolbar.scrollWidth-toolbar.clientWidth };
    })()`);
    console.log("caret", JSON.stringify(metrics));
    assert.ok(metrics.left >= 0 && metrics.right >= 0 && metrics.width >= 1 && metrics.height > 0);
    assert.ok(metrics.top >= 0 && metrics.bottom >= 0, "Caret scrolled out of view");
    assert.ok(metrics.gap >= 0 && metrics.overflow === 0);
    // A cursor can have a DOM box yet be clipped, transparent or behind a mask.
    if (name === "empty") {
      const pixel = x => image.crop({ x, y: metrics.y, width: 1, height: 1 }).toBitmap();
      const ink = pixel(metrics.x);
      const background = pixel(metrics.x - 4);
      const difference = [0, 1, 2].map(i => Math.abs(ink[i] - background[i]));
      assert.ok(Math.max(...difference) > 80, "Insert caret indistinguishable from background");
    }
  }

  win.setSize(1280, 850);
  await ready(".cm-content[contenteditable=true]");
  const checkInsert = async () => {
    await ready(".cm-focused");
    assert.ok(await js(`document.activeElement === ${visible(".cm-content")}`));
    assert.equal(await js(`${visible(".composer-vim-mode")}.getAttribute("aria-label")`), "Vim: Insert mode");
  };
  await checkInsert();
  const current = '#chats-sidebar .row[aria-selected="true"]';
  await ready(current);
  const center = await js(`(() => {
    const row = document.querySelector('${current}');
    row.scrollIntoView({ block: "center", behavior: "instant" });
    const box = row.getBoundingClientRect();
    return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
  })()`);
  web.sendInputEvent({ type: "mouseMove", ...center });
  await wait(100);
  assert.ok(await js(`(() => {
    const hit = document.elementFromPoint(${center.x}, ${center.y});
    return hit.closest('.row[aria-selected="true"]') && !hit.closest("button");
  })()`), "The middle of a hovered chat must open the chat, not trigger an action");
  web.sendInputEvent({ type: "mouseMove", x: 900, y: 300 });
  if (await js(`!!document.querySelector('${current} [aria-label="Snooze chat"]')`)) {
    await key("Tab");
    await js(`document.querySelector('${current}').focus()`);
    for (let i = 0; i < 6 && await js("document.activeElement.ariaLabel") !== "Snooze chat"; i++) {
      await key("Tab");
      assert.ok(await js('!!document.activeElement.closest(".row")'), "Tab reaches a chat's actions from its row");
    }
    // One step, with the time it comes back and a way to take it back.
    await key("Space");
    await ready(".list-undo button");
    assert.match(await js('document.querySelector(".list-undo").textContent'), /^Snoozed until /);
    await js('document.querySelector(".list-undo button").click()');
    await ready(current);
  }
  await js(`${visible(".cm-content[contenteditable=true]")}.focus()`);
  await checkInsert();
  await checkCaret("empty");
  await ready('.pearl .send-button[aria-label="Dictate message"]:enabled');
  // Hold preparation so we can check the animation without opening a microphone.
  const preparation = Promise.withResolvers();
  stub("dictation:prepare", () => preparation.promise);
  const mic = visible(".pearl .send-button:enabled");
  const buttonBounds = () => js(`${mic}.getBoundingClientRect().toJSON()`);
  const idle = await buttonBounds();
  await js(`${mic}.click()`);
  await ready('.pearl .dictation-glyph[data-phase="preparing"]');
  await wait(400);
  assert.deepEqual(await buttonBounds(), idle, "The waveform must stay inside the microphone button");
  await key("Escape");
  await ready('.pearl .send-button[aria-label="Dictate message"]:enabled');
  preparation.resolve();
  await web.insertText("A quick check ".repeat(30));
  await checkCaret("wrapped");
  await ready('.pearl .send-button[aria-label="Send"]:enabled');
  if (!settings.colorTheme || settings.colorTheme === "klein") {
    const send = await js(`(() => {
      const button = ${visible(".pearl .send-button:enabled")};
      return {
        dark: matchMedia("(prefers-color-scheme: dark)").matches,
        fill: getComputedStyle(button).backgroundColor,
        text: getComputedStyle(document.body).color,
        arrow: getComputedStyle(button.querySelector("path")).stroke,
        ground: getComputedStyle(document.body).backgroundColor,
      };
    })()`);
    assert.equal(send.fill, send.text, "Send is the text colour");
    assert.equal(send.ground, send.dark ? "rgb(0, 0, 0)" : "rgb(251, 251, 250)");
    assert.equal(send.arrow, send.ground);
  }
  win.setSize(760, 650);
  await checkCaret("compact");
  // Both ways of controlling this computer must stay visible and independently stoppable.
  const access = (on) => {
    const chats = on ? [{ chatId: "00000000-0000-4000-8000-000000000099", pairedFrom: "Test laptop" }] : [];
    const controllers = on ? [{ id: "test", device: "Test phone", since: 1, viewOnly: false }] : [];
    web.send("klein:computer", { type: "state", state: { paused: false, chats } });
    web.send("klein:remote", { type: "state", state: { enabled: true, controllers } });
  };
  access(true);
  await ready(".computer-incoming + .computer-incoming");
  assert.ok(await js(`[...document.querySelectorAll(".computer-incoming button")].every(button => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })`), "Both stop buttons must be reachable");
  access(false);
  await ready(".toolbar + #workspace");
  assert.ok(await js('document.querySelector("#workspace").getBoundingClientRect().top === document.querySelector(".toolbar").getBoundingClientRect().bottom'),
    "The chat fills the space below the toolbar again");
  await key("Escape");
  await capture("normal", ".cm-focused .cm-fat-cursor");
  await key(":");
  await capture("command", ".cm-vim-panel input");
  await key("Escape");
  // A running turn exposes a separate Queue action without moving Stop.
  const chatId = layout.tabs.find(tab => tab.id === layout.activeTabId).chatId;
  web.send("klein:event", {
    sessionId: "test-" + chatId,
    event: { type: "turn.started", turnId: "test-turn", timestamp: Date.now() },
  });
  web.send("klein:event", {
    sessionId: "test-" + chatId,
    event: { type: "usage.updated", timestamp: Date.now(), usage: {
      contextUsed: 97500, contextWindow: 100000, inputTokens: 21512, cachedInputTokens: 9050,
      outputTokens: 993, reasoningTokens: 380, costUSD: 0.12,
    } },
  });
  await capture("running", ".queue-button");
  assert.ok(await js(`(() => {
    const bar = ${visible(".pearl-trailing")};
    return bar.closest(".pearl-controls").querySelector(".model-trigger").checkVisibility() && bar.querySelector(".queue-button").textContent.includes("Queue")
      && bar.lastElementChild.getAttribute("aria-label") === "Stop" && bar.scrollWidth <= bar.clientWidth + 1;
  })()`), "Running controls should fit the compact composer");
  // The narrowest window groups the reasoning with the model and keeps only Queue's keys.
  win.setSize(720, 650);
  await capture("grouped", '.pearl[data-compact="true"]');
  assert.ok(await js(`(() => {
    const box = ${visible('.pearl[data-compact="true"]')};
    const bar = box.querySelector(".pearl-controls");
    return !box.querySelector(".level-trigger") && box.querySelector(".model-trigger-level").checkVisibility()
      && box.querySelector(".queue-button").textContent.trim() === "Alt" && box.querySelector(".composer-vim-mode").checkVisibility()
      && box.querySelector(".permission-trigger").checkVisibility() && bar.scrollWidth <= bar.clientWidth + 1;
  })()`), "A narrow composer groups its controls without hiding the Vim mode or permission");
  // The chat's context stays away until its button or the window's edge asks for it.
  const card = '.aside[data-shown="true"]';
  assert.equal(await js(`document.querySelector('${card}')`), null, "The context starts out of sight");
  win.setSize(1200, 650);
  await wait(200);
  await js('document.querySelector(".context-pin").click()');
  await ready(card + " .context-usage");
  await js(`document.querySelector('${card} .context-usage').click()`);
  await capture("usage", card);
  assert.equal(await js(`document.querySelectorAll('${card} .context-part').length`), 6);
  await js(`document.querySelector('${card} .context-usage').focus()`);
  await key("Escape");
  assert.ok(await js(`!document.querySelector('${card}') && document.activeElement.matches(".context-pin")`));
  // Stack a large checklist and a long quote above the wrapped draft.
  win.setSize(760, 520);
  const items = Array.from({ length: 12 }, (_, i) => ({ id: String(i), text: "Step " + i, status: "pending" }));
  web.send("klein:checklist", { chatId, checklist: { chatId, title: "Plan", items, version: 1 } });
  await ready(".cl-dock-toggle");
  await js(`${visible(".cl-dock-toggle")}.click()`);
  await capture("checklist", ".cl-dock");
  assert.ok(await js(`(() => {
    const fade = ${visible(".composer-fade")}.getBoundingClientRect();
    const docks = ${visible(".composer-docks")}.getBoundingClientRect();
    return fade.top <= docks.top && getComputedStyle(${visible(".composer-fade")}, "::after").backdropFilter.includes("blur(")
      && docks.top >= document.querySelector(".toolbar").getBoundingClientRect().bottom - 1;
  })()`), "The expanded checklist blurs the thread behind it and stops below the bar");
  await js(`${visible(".thread")}.dispatchEvent(new CustomEvent("klein-viz-followup", {
    detail: { prompt: "Long quoted reply ".repeat(60) }
  }))`);
  await ready(".composer-reply-open");
  await js(`${visible(".composer-reply-open")}.click()`);
  await capture("composer-context", '.composer-reply[data-open="true"]');
  assert.ok(await js(`(() => {
    const stack = ${visible(".composer-context-stack")};
    const hit = el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    };
    return stack.scrollWidth <= stack.clientWidth && hit(stack.querySelector(".composer-context-remove"))
      && hit(${visible(".cl-dock-toggle")}) && hit(${visible(".send-button")});
  })()`), "Checklist, reply removal and Stop should all be reachable");
  await js(`${visible(".composer-reply .composer-context-remove")}.click()`);
  web.send("klein:checklist", { chatId, checklist: null });
  win.setSize(760, 650);
  // Enter puts the message into the running turn and stays in the chat.
  const sent = [], joined = [];
  stub("session:prompt", (_, request) => { sent.push(request.input.turnId); });
  stub("session:steer-queued", (_, request) => { joined.push(request); return true; });
  await js(`${visible(".composer-vim .cm-content")}.focus()`);
  await key("Enter");
  await checkInsert();
  await js(`${visible(".queue-tray .tab-head")}.click()`);
  await ready(".queue-joining");
  assert.equal(sent.length, 1);
  assert.deepEqual(joined, [{ sessionId: "test-" + chatId, turnId: sent[0], join: true }]);
  web.send("klein:event", {
    sessionId: "test-" + chatId,
    event: { type: "turn.steered", turnId: sent[0], intoTurnId: "test-turn", timestamp: Date.now() },
  });
  await ready(".message-steered");
  assert.equal(await js('document.querySelector(".queue-row")'), null, "A message the agent read leaves the queue");
  // A settled turn can clip both sides of a wide frame even when its bounds look right.
  writeFileSync("/work/wide.html", '<div style="height:80px;background:teal"></div>');
  const text = 'Preview\n\nvisualize{"path":"/work/wide.html","mode":"wide"}';
  for (const event of [
    { type: "message.completed", text },
    { type: "turn.completed", result: { turnId: "test-turn", text, stopReason: "completed", filesChanged: [] } },
  ]) web.send("klein:event", { sessionId: "test-" + chatId, event: { ...event, timestamp: Date.now() } });
  const preview = '.turn-block[data-settled="true"] .viz[data-wide="true"]:not([data-loading]) .viz-frame';
  for (const width of [1460, 760]) {
    win.setSize(width, 650);
    await capture("wide-preview-" + width, preview);
    const bounds = await js(`(() => {
      const frame = ${visible(preview)};
      const rect = frame.getBoundingClientRect();
      const column = frame.closest(".message-row").getBoundingClientRect();
      return { width: rect.width, column: column.width, edges: [rect.left + 2, rect.right - 2].map(x =>
        document.elementFromPoint(x, rect.top + rect.height / 2) === frame) };
    })()`);
    assert.deepEqual(bounds.edges, [true, true], "Both edges of the preview should be interactive");
    assert.ok(Math.abs(bounds.width - bounds.column) < 1, "A visualization keeps to the text's edges");
  }
  // Its own button opens it over the window, and Escape puts it back.
  win.setSize(1460, 650);
  const expand = `${visible('.viz > .viz-expand')}`;
  await js(`${expand}.focus()`);
  await js(`${expand}.click()`);
  await capture("wide-expanded", ".viz[data-expanded] .viz-frame");
  assert.ok(await js('document.querySelector(".viz[data-expanded]").getBoundingClientRect().width > 1300'));
  await key("Escape");
  assert.equal(await js('document.querySelector(".viz[data-expanded]")'), null);
  assert.ok(await js('document.activeElement.matches(".viz-expand")'));
  win.setSize(760, 650);
  await wait(100);
  // A transient sidebar must leave the desktop layout intact.
  win.setSize(720, 520);
  web.setZoomFactor(2);
  await ready('.app[data-chats="hidden"]');
  await js('document.querySelector(".sidebar-toggle").click()');
  await ready(".list-scrim");
  assert.ok(await js('document.activeElement.closest("#chats-sidebar") !== null'));
  await key("Escape");
  await ready('.app[data-chats="hidden"]');
  assert.ok(await js('document.activeElement.matches(".sidebar-toggle")'));
  web.setZoomFactor(1);
  win.setSize(760, 650);
  await ready('.app[data-chats="shown"]');
  // Exercise the computer menu without starting a server or pairing a device.
  web.send("klein:mobile", { running: true, phones: 1 });
  await ready(".toolbar-switcher");
  assert.equal(await js('document.querySelectorAll(".toolbar-switcher").length'), 1);
  assert.equal(await js('document.querySelector(".toolbar").innerText.includes("Mobile on")'), false);
  await js('document.querySelector(".toolbar-switcher").click()');
  await capture("computers", ".toolbar .menu");
  assert.ok(await js('document.querySelector(".toolbar .menu").innerText.includes("Stop mobile server")'));
  await key("Escape");
  // At 200% zoom a long computer name gives way before anything leaves the toolbar.
  web.setZoomFactor(2);
  await wait(250);
  assert.ok(await js(`(() => {
    const label = document.querySelector(".workspace-switcher-label");
    const name = label.textContent;
    try {
      label.textContent = "Upstairs Studio Workstation";
      const button = label.parentElement.getBoundingClientRect();
      return document.querySelector(".bar-tools").getBoundingClientRect().right <= innerWidth
        && button.height === 28
        && [...label.parentElement.children].every(e => e.getBoundingClientRect().right <= button.right);
    } finally {
      label.textContent = name;
    }
  })()`), "The computer switcher fits a narrow toolbar at 200% zoom");
  web.setZoomFactor(1);
  await wait(250);
  await js('document.querySelector(".context-pin").click()');
  await capture("chat-actions", card);
  const actions = await js(`document.querySelector('${card}').innerText`);
  for (const label of ["Checklist", "Terminal", "Open in "]) assert.ok(actions.includes(label), label);
  await key("Escape");
  assert.equal(await js(`document.querySelector('${card}')`), null);
  // Exercise xterm against a real shell in the disposable profile.
  if (projects.find(p => p.id === layout.tabs.find(tab => tab.id === layout.activeTabId)?.projectId)?.path === "/work") {
    const click = selector => js(`${visible(selector)}.click()`);
    const terminal = ".panel-terminal .xterm-helper-textarea";
    const output = async text => {
      for (let i = 0; i < 100; i++) {
        if (await js(`document.querySelector(".panel-terminal .xterm-rows")?.textContent.includes(${JSON.stringify(text)})`)) return;
        await wait(50);
      }
      writeFileSync("/work/shots/missing-terminal.png", (await web.capturePage()).toPNG());
      throw new Error("Missing terminal output: " + text);
    };
    const enter = async line => {
      await ready(terminal + ":focus");
      await clipboard.writeText(line);
      // Chromium hands the page an empty paste while a fresh copy is still settling.
      await wait(300);
      await key("V", ["control", "shift"]);
      await output(line);
      await key("Enter");
    };
    await click(".context-pin");
    await ready(card);
    await js('Array.from(document.querySelectorAll(".context-action")).find(b => b.textContent.startsWith("Terminal")).click()');
    await enter("test -t 0 && pwd");
    await output("/work");
    await enter("cd /tmp && read answer");
    await key("o");
    await key("k");
    await key("Enter");
    await click(".panel-toggle");
    await wait(300);
    await click(".panel-toggle");
    await output("cd /tmp && read answer");
    await js("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    await enter('echo "$answer:$PWD"');
    await output("ok:/tmp");
    await key("x");
    await key("W", ["control"]);
    await enter("sleep 30");
    await key("C", ["control"]);
    await enter("echo $((34+8))");
    await output("42");
    await capture("terminal", ".panel-terminal");
    assert.equal(await js('getComputedStyle(document.querySelector(".panel-terminal .xterm-viewport")).backgroundColor'), "rgba(0, 0, 0, 0)");
    const rows = () => js('document.querySelector(".panel-terminal .xterm-rows").childElementCount');
    const before = await rows();
    win.setSize(760, 840);
    await wait(350);
    const after = await rows();
    assert.ok(after > before);
    await enter("echo size=$(stty size)");
    await output("size=" + after + " ");
    await enter("exit 7");
    await ready(".terminal-bar button:not(.icon-button)");
    assert.ok(await js('document.querySelector(".terminal-bar").textContent.includes("exited with code 7")'));
    await click(".terminal-bar button");
    await enter("pwd");
    await output("/work");
    await key("Escape", ["shift"]);
    await ready('.terminal-bar [aria-label="Clear terminal"]:focus');
    await js(`document.querySelector('[aria-label="Close Terminal"]').click()`);
    await ready(".side-panel [aria-label='Open in panel']");
    assert.ok(await js('!document.querySelector(".panel-terminal")'));
    win.setSize(760, 650);
    await click(".panel-toggle");
    await wait(300);
  }
  assert.ok(await js(`(() => {
    const [create, search] = document.querySelectorAll(".list-nav > button, .list-search > button:first-child");
    const mod = document.body.dataset.platform === "darwin" ? "⌘" : "Ctrl+";
    return create.textContent === "New chat" + mod + "T" && search.ariaLabel === "Search chats"
      && search.querySelector("kbd").textContent === mod + "K"
      && search.getBoundingClientRect().bottom < document.querySelector("#chats-sidebar .row").getBoundingClientRect().top
      && !document.querySelector('#chats-sidebar [aria-label="Settings"]');
  })()`), "A new chat and search come first in the list");
  for (const [button, name, selector] of [
    [".model-trigger", "model", ".choices"],
    [".level-trigger", "level", ".choices"],
    [".permission-trigger", "permission", ".choices"],
    ['#chats-sidebar [aria-label="Search chats"]', "search", ".palette"],
  ]) {
    await js(`${visible(button)}.click()`);
    await capture(name, selector);
    if (name === "permission") {
      assert.deepEqual(await js(`Array.from(document.querySelectorAll(".choices .choice-name"), e => e.textContent)`),
        ["Just looking", "Ask first", "Auto", "Full access"], "Every permission says its name");
    }
    if (name === "search") {
      const selection = () => js(`(() => {
        const input = document.activeElement;
        const row = document.getElementById(input.getAttribute("aria-activedescendant"));
        return input.matches('.palette [role="combobox"]') && row?.matches('[role="option"][aria-selected="true"]')
          && document.getElementById(input.getAttribute("aria-controls"))?.contains(row) && row.id;
      })()`);
      const first = await selection();
      assert.ok(first, "Search should announce the selected result");
      await key("Down");
      assert.ok(await selection());
      assert.notEqual(await selection(), first);
      await key("Tab");
      assert.ok(await js('document.activeElement.matches(".palette-input input")'));
    }
    if (name === "model") {
      const active = () => js('document.getElementById(document.activeElement.getAttribute("aria-activedescendant"))?.textContent');
      assert.ok(await js('document.activeElement.matches(\'.choices [role="combobox"]\')'));
      const width = await js('document.querySelector(".choices").offsetWidth');
      await web.insertText("everyday");
      await wait(100);
      assert.match(await active(), /^Sonnet/);
      assert.ok(await js('document.querySelector(".choices").offsetWidth') <= width + 1);
      await key("Escape");
      assert.equal(await js("document.activeElement.value"), "", "The first Escape clears what was typed");
      await key("Down");
      assert.ok(await active());
    }
    if (name === "level") {
      const picked = () => js('document.querySelector(".level-trigger").textContent');
      const before = await picked();
      await key("End");
      assert.equal(await picked(), before, "Walking the levels changes nothing");
      await web.insertText("ex");
      await key("Enter");
      assert.equal(await picked(), "Extra high");
      await js(`${visible(button)}.click()`);
      await ready(selector);
    }
    await key("Escape");
    await wait(200);
  }
  await key(",", ["control"]);
  await capture("settings", ".settings-page");
  assert.ok(await js('document.activeElement.matches(".settings-search-input")'));
  await key("Tab", ["shift"]);
  assert.ok(await js('!!document.activeElement.closest(".settings-page")'), "Settings keeps reverse Tab inside");
  await key("Tab");
  assert.ok(await js('document.activeElement.matches(".settings-search-input")'));
  await key("Tab");
  await key("End");
  assert.ok(await js('document.activeElement.matches(".section-destination:last-child button")'));
  await key("Home");
  await key("Space");
  assert.ok(await js('document.activeElement.matches(".workspace-scroll")'));
  await key("f", ["control"]);
  assert.ok(await js('document.activeElement.matches(".settings-search-input")'));
  // 2x zoom in a narrow window exercises the compact section layout.
  const sectionCount = await js('document.querySelectorAll(".section-nav button").length');
  web.setZoomFactor(2);
  await ready(".section-picker");
  for (let i = 0; i < sectionCount; i++) {
    await js('document.querySelector(".section-picker").click()');
    await ready(".select-menu");
    assert.equal(await js('document.querySelectorAll(".select-menu [role=option]").length'), sectionCount);
    await js(`document.querySelectorAll(".select-menu [role=option]")[${i}].click()`);
    await wait(250);
    const id = await js('document.querySelector(".settings-content").dataset.section');
    await checkAccessibility("settings-" + id, ".settings-page");
    if (id === "chats") {
      const picker = '.settings-content [role="combobox"]';
      await js(`${visible(picker)}.focus()`);
      await key("Enter");
      await capture("settings-choices", ".select-menu");
      await checkAccessibility("settings-choices", ".select-menu");
      await key("Escape");
      assert.ok(await js(`document.activeElement.matches('.settings-page [role="combobox"][aria-expanded="false"]')`));
    }
    const overflow = await js('document.querySelector(".workspace-scroll").scrollWidth - document.querySelector(".workspace-scroll").clientWidth');
    assert.ok(overflow <= 1, id + " settings overflow at 200% zoom");
  }
  // Pairing is a focused task inside Settings → Machines.
  await key("f", ["control"]);
  await web.insertText("phone");
  const manageAccess = ".mc-panel .settings-group .settings-row .btn";
  await ready(manageAccess);
  assert.equal(await js(`${visible(manageAccess)}.textContent`), "Manage access…");
  await js(`${visible(manageAccess)}.focus()`);
  await key("Space");
  await ready(".mobile-qr");
  await checkAccessibility("pair-phone", ".mobile-dialog");
  await js('document.querySelector(".mobile-routes [aria-checked=true]").focus()');
  await key("Right");
  await ready(".mobile-pair-code");
  await js('document.querySelector(".mobile-dialog summary").click()');
  await ready(".mobile-meta");
  await checkAccessibility("pair-computer", ".mobile-dialog");
  assert.ok(await js(`[".mobile-dialog", ".mobile-body", ".mobile-meta"].every(selector => {
    const el = document.querySelector(selector);
    return el.scrollWidth <= el.clientWidth + 1;
  })`), "Connection details fit at 200% zoom");
  await js('document.querySelector(\'.mobile-meta [aria-label="Show token"]\').click()');
  await ready('.mobile-meta [aria-label="Hide token"]');
  await js('document.querySelector(".mobile-dialog summary").click()');
  await ready(".mobile-dialog details:not([open])");
  await js('document.querySelector(".mobile-dialog summary").click()');
  await ready('.mobile-meta [aria-label="Show token"]');
  await key("Escape");
  assert.ok(await js(`document.activeElement.matches("${manageAccess}")`), "Pairing returns focus to Machines");
  await key("f", ["control"]);
  await key("Escape");
  web.setZoomFactor(1);
  await ready(".section-nav");
  await key("Escape");
  await wait(200);
  // Exercise the real renderer, preload and main handler without launching a browser.
  const openExternal = shell.openExternal;
  const opened = [];
  shell.openExternal = async url => { opened.push(url); };
  try {
    await key("F1");
    await ready('.settings-content[data-section="help"] .help-shortcuts summary');
    await capture("help", ".settings-page");
    assert.equal(opened.length, 0);
    await js('Array.from(document.querySelectorAll(".help-section button")).find(b => b.textContent.trim() === "Report issue").focus()');
    assert.ok(await js('document.activeElement.matches(".help-section .btn.primary")'));
    await key("Enter");
    assert.equal(opened.length, 1);
    const draft = new URL(opened[0]);
    assert.equal(draft.origin + draft.pathname, "https://github.com/yvescomputer/klein/issues/new");
    assert.equal(draft.searchParams.get("title"), "[Linux] ");
    assert.ok(draft.searchParams.get("body").includes(app.getVersion() + " on Linux"));
    await js('document.querySelector(".help-section .btn.link").click()');
    await wait(150);
    assert.equal(opened.length, 2);
    assert.equal(opened[1], "mailto:hello@yves.computer?subject=Klein%20feedback");
  } finally {
    shell.openExternal = openExternal;
  }
  await js('document.querySelector(".help-diagnostics summary").click()');
  await ready('.help-diagnostics textarea[aria-label="Diagnostics preview"]');
  await js('document.querySelector(".help-shortcuts summary").click()');
  await ready(".help-shortcuts kbd");
  assert.ok(await js(`(() => {
    const help = document.querySelector('.settings-content[data-section="help"]');
    return help.scrollWidth <= help.clientWidth && Array.from(help.querySelectorAll("kbd")).some(k => k.textContent === "F1");
  })()`), "F1 should open Help and list keyboard shortcuts without horizontal scrolling");
  await key("Escape");
  await wait(200);
  await js(`${visible(current)}.focus()`);
  const focused = await js(`(() => {
    const row = document.activeElement;
    const color = name => { const probe = document.createElement("i"); probe.style.color = "var(" + name + ")"; row.append(probe);
      const value = getComputedStyle(probe).color; probe.remove(); return value; };
    return { fill: getComputedStyle(row).backgroundColor, selected: color("--selected"), text: getComputedStyle(row).color, full: color("--foreground") };
  })()`);
  assert.equal(focused.fill, focused.selected);
  assert.equal(focused.text, focused.full, "The selected chat's title is at full strength");
  const ring = (selector) => js(`(() => {
    const element = ${visible(selector)}, before = document.activeElement;
    element.focus({ focusVisible: true });
    const style = document.activeElement === element ? getComputedStyle(element).outlineStyle : "not focused";
    before.focus({ focusVisible: true });
    return style;
  })()`);
  assert.equal(await ring("#workspace"), "none", "The workspace takes focus without a ring");
  assert.equal(await ring(".thread"), "none", "The conversation takes focus without a ring");
  assert.equal(await ring(".sidebar-toggle"), "solid", "A button keeps its ring");
  await key("Home");
  assert.ok(await js('document.activeElement.matches(".row")'));
  await key("End");
  assert.ok(await js('document.activeElement.matches(".row")'));
  await js('document.querySelector(".sidebar-toggle").click()');
  await capture("hidden-sidebar", ".toolbar .bar-lead button");
  assert.equal(await js('document.querySelectorAll(".toolbar .toolbar-switcher").length'), 1);
  assert.ok(await js('document.querySelector("#chats-sidebar").inert'));
  const breadcrumbs = () => js('[".bar-project", ".bar-chat"].map(s => document.querySelector(s).checkVisibility())');
  assert.deepEqual(await breadcrumbs(), [false, false], "Hide both breadcrumbs in a narrow toolbar");
  win.setSize(1180, 650);
  await ready(".bar-chat");
  assert.deepEqual(await breadcrumbs(), [true, true], "Restore the breadcrumbs when the toolbar widens");
  win.setSize(760, 650);
  await wait(250);
  // Exercise the macOS inset at 200% zoom on the Linux runner.
  assert.ok(await js(`(() => {
    const body = document.body;
    const platform = body.dataset.platform;
    try {
      body.dataset.platform = "darwin";
      body.style.setProperty("--window-zoom", "2");
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const toggle = rect(".sidebar-toggle");
      const chat = rect(".bar-lead button");
      return toggle.left === 42 && toggle.right <= chat.left && toggle.top === chat.top
        && toggle.width === chat.width && toggle.height === chat.height
        && rect(".sidebar-toggle svg").width === rect(".bar-lead button svg").width;
    } finally {
      body.dataset.platform = platform;
      body.style.removeProperty("--window-zoom");
    }
  })()`), "The Mac sidebar button matches New chat and clears the traffic lights at 200% zoom");
  assert.ok(await js(`(() => {
    const toggle = document.querySelector(".sidebar-toggle");
    const r = toggle.getBoundingClientRect();
    return toggle.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  })()`), "The toolbar obscures the toggle when the sidebar is hidden");
  web.setZoomFactor(2);
  await wait(250);
  assert.ok(await js(`[".sidebar-toggle", ".bar-lead button", ".panel-toggle", ".toolbar-switcher"].every(selector => {
    const button = document.querySelector(selector);
    const r = button.getBoundingClientRect();
    return r.right <= innerWidth && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })`), "Workspace actions must still fit at 200% zoom");
  web.setZoomFactor(1);
  await wait(250);
  await js('document.querySelector(".sidebar-toggle").click()');
  await capture("sidebar", current);
  assert.ok(await js(`(() => {
    const row = ${visible(current)};
    const r = row.getBoundingClientRect();
    return row.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  })()`), "Active chat is obscured after restoring the sidebar");
  await js(`${visible(current)}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))`);
  await capture("chat-menu", ".menu");
  assert.ok(await js('Array.from(document.querySelectorAll(".menu-item")).some(e => e.textContent.startsWith("Snooze for "))'));
  await key("Escape");
  if (await js('!!document.querySelector(".list-scroll [data-shelf] .list-more[aria-expanded]")')) {
    const count = () => js('document.querySelectorAll("#chats-sidebar .row").length');
    const before = await count();
    await js('document.querySelector(".list-scroll [data-shelf] .list-more[aria-expanded]").click()');
    assert.ok(await count() > before);
  }
  // Ctrl+N follows the conversation. New chat goes to the project last used, which it was in too.
  const sourceProject = await js('document.querySelector(".bar-project").textContent.trim()');
  await js(`${visible(current)}.focus()`);
  await key("n", ["control"]);
  await ready(".composer-tray");
  assert.equal(await js(`${visible(".tray-picker")}.innerText.trim()`), sourceProject, "Ctrl+N should keep the active project");
  await js(`${visible(".list-nav > button")}.click()`);
  assert.equal(await js(`${visible(".tray-picker")}.innerText.trim()`), sourceProject, "New chat should open on the project last used");
  // Ctrl+T there goes on to other projects, ends without one and starts over, with what was typed.
  // Without an agent on this machine (CI) the box takes no text, and the page says how to get one.
  const box = visible(".start .cm-content[contenteditable=true]");
  await ready(".start .cm-content[contenteditable=true], .start-agents");
  const typable = await js(`!!${box}`);
  if (typable) {
    await js(`${box}.focus()`);
    await web.insertText("Kept between projects");
  }
  const passed = [];
  while (passed.length < 50 && passed.at(-1) !== sourceProject) {
    web.send("klein:menu", "new-tab");
    await wait(150);
    passed.push(await js(`${visible(".tray-picker")}.innerText.trim()`));
  }
  assert.equal(passed.at(-2), "Add folder", "Ctrl+T should step through the projects: " + passed);
  assert.equal(new Set(passed).size, passed.length, "Each project comes once: " + passed);
  if (typable) {
    assert.equal(await js(`${box}.textContent`), "Kept between projects");
    assert.ok(await js(`document.activeElement === ${box}`), "The focus stays in the message box");
    await js('document.execCommand("selectAll"); document.execCommand("delete")');
  }
  // Typing finds a folder. The button beside the picked one takes it away again.
  await js(`${visible(".tray-picker button")}.click()`);
  await ready(".tray-menu-search");
  await web.insertText(sourceProject);
  await key("Enter");
  await wait(300);
  assert.equal(await js(`${visible(".tray-picker")}.innerText.trim()`), sourceProject);
  await js(`${visible(".composer-tray-remove")}.focus()`);
  await key("Enter");
  await wait(300);
  assert.equal(await js(`${visible(".tray-picker")}.innerText.trim()`), "Add folder");
  if (typable) {
    assert.ok(await js(`document.activeElement === ${box}`), "Removing the folder goes back to the message box");
    assert.equal(await js(`${box}.querySelector(".cm-placeholder").textContent`), "Ask anything. @ to mention, / for commands");
  }
  await capture("new-chat", ".composer-tray");
  win.setSize(1280, 850);
  await wait(300);
  assert.ok(await js(`(() => {
    const name = document.querySelector(".bar-project");
    return name.textContent === "No project" && name.scrollWidth <= name.clientWidth;
  })()`), "A short project name should fit in a wide toolbar");
  win.setSize(760, 650);
  await wait(300);
  assert.ok(await js(`(() => {
    const start = ${visible(".composer-tray")}.closest(".start");
    return !start.querySelector(".start-label, .import-row-start, .archived-row")
      && !start.textContent.includes("Import chats");
  })()`), "New chats should not list recent threads or an import button");
  assert.ok(await js(`(() => {
    const tray = ${visible(".composer-tray")};
    const bar = getComputedStyle(tray);
    const card = getComputedStyle(tray.closest(".composer-content").querySelector(".pearl"));
    return !tray.querySelector('[role="checkbox"]')
      && tray.querySelectorAll(".tray-picker").length === 1
      && !tray.querySelector(".composer-tray-remove")
      && bar.borderTopLeftRadius === card.borderTopLeftRadius
      && bar.borderTopRightRadius === card.borderTopRightRadius
      && bar.cornerTopLeftShape === card.cornerTopLeftShape
      && bar.borderBottomLeftRadius === "0px";
  })()`), "With one computer and no folder, only the folder picker should sit above the composer with matching corners");
  assert.equal(await js(`${visible(".tray-picker")}.innerText.trim()`), "Add folder");
  // A disabled wallpaper should leave neither the canvas nor the glow behind the heading.
  await key(",", ["control"]);
  await ready(".section-nav");
  await js('Array.from(document.querySelectorAll(".section-nav button")).find(b => b.textContent === "Appearance").click()');
  const toggle = '.settings-content[data-section="appearance"] .settings-row:has(.ki-image) [role="switch"]';
  const choose = '.settings-content[data-section="appearance"] .settings-row button:has(.ki-image)';
  await ready(choose);
  assert.equal(await js(`document.querySelector('${toggle}') === null`), true, "An empty background needs only one chooser");
  await js(`${visible(choose)}.click()`);
  await ready(".wallpapers-head");
  await js('document.querySelector(".wallpapers-tab").click()');
  await ready(".wallpaper-use");
  await js('document.querySelector(".wallpaper-use").click()');
  await ready('.chat-backdrop canvas[data-drawn="true"]');
  await js('document.querySelector(".wallpapers-tab:has(.ki-image-off)").click()');
  await ready('.panes[data-backdrop="false"]');
  await key("Escape");
  await js(`${visible(toggle)}.click()`);
  await ready('.chat-backdrop canvas[data-drawn="true"]');
  await js(`${visible(toggle)}.click()`);
  await key("Escape");
  await ready('.panes[data-backdrop="false"] .start-inner');
  assert.equal(await js('document.querySelector(".chat-backdrop, .panes[data-backdrop-blur]") === null'), true);
  await js(`${visible(".tray-picker button")}.click()`);
  await capture("folders", ".tray-menu");
  // With one computer, the way to another is the last row here: Up from the field goes round to it.
  await key("Up");
  assert.equal(await js('document.activeElement.textContent'), "Use another computer…");
  await key("Enter");
  await ready(".section-nav");
  await capture("connections", ".settings-content");
  await key("Escape");
  await ready(".composer-tray");
  // A real folder enables Run before the first message.
  await js(`${visible(".tray-picker button")}.click()`);
  await ready(".tray-menu");
  const hasFolder = await js(`(() => {
    const folder = document.querySelector(".tray-menu [role=option][aria-selected=false]");
    folder?.click();
    return !!folder;
  })()`);
  if (!hasFolder) await key("Escape");
  const panels = [["Checklist", ".cl-pane"]];
  if (hasFolder) panels.push(["Terminal", ".run"]);
  for (const [label, pane] of panels) {
    await js('document.querySelector(".context-pin").click()');
    await ready(card);
    await js(`Array.from(document.querySelectorAll(".context-action")).find(b => b.textContent.startsWith("${label}")).click()`);
    await ready(".side-panel " + pane);
    assert.equal(await js(`document.querySelector('${card}')`), null, "Using the context puts it away");
    await js('document.querySelector(".panel-toggle").click()');
    await wait(300);
  }
  assert.deepEqual(failures, [], "Accessibility violations");
}

import("./dist/main.js");
