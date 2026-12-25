// Loaded by restart.sh projectless with an empty workspace and the simulated Pi provider.
const { app } = require("electron");
const assert = require("node:assert/strict");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");

exports.run = async ({ web, js, visible, pass }) => {
  async function element(selector) {
    const query = `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e => e.checkVisibility())`;
    for (let i = 0; i < 100; i++) {
      if (await js(`!!${query}`)) return query;
      await wait(75);
    }
    throw new Error("Missing " + selector + " in " + await js("document.body.innerText.slice(0,600)"));
  }
  async function send(message, title = message) {
    await js(`${await element(".pearl textarea:enabled")}.focus()`);
    await web.insertText(message);
    await js(`${await element('.send-button[aria-label="Send"]:enabled')}.click()`);
    for (let i = 0; i < 100; i++) {
      const done = await js(`(async () => {
        const chat = (await klein.listChats()).find(c => c.messageCount && c.title.includes(${JSON.stringify(title)}));
        if (!chat) return false;
        return (await klein.chatHistory(chat.id)).transcript.some(m => m.text === ${JSON.stringify("echo: " + message)});
      })()`);
      if (done) break;
      const error = await js('document.querySelector(".start[data-active=true] .start-error:not([data-busy])")?.innerText');
      if (error) throw new Error(error);
      if (i === 99) throw new Error("Missing reply to " + message + " in " + JSON.stringify(await js("klein.listChats()")));
      await wait(75);
    }
    return js('document.querySelector(".bar-title").title');
  }
  // Settled is a row at the foot of the list that opens in place.
  const settled = async () => js(`Array.from(document.querySelectorAll(".drawer-row button")).find(b => b.textContent.startsWith("Settled")).click()`);
  if (!existsSync("/work/first")) {
    await visible("No project");
    assert.equal(await js(`${await element(".tray-picker")}.innerText.trim()`), "No project");
    const first = await send("First question");
    assert.match(first, /^\/work\/profile\/chats\/(?:compat-)?[a-f0-9-]+$/);
    if (existsSync("/work/dist/old-host.js")) assert.match(first, /\/compat-/);
    writeFileSync(first + "/answer.txt", "kept");
    const [chat] = await js("klein.listChats()");
    const files = await js(`klein.listAllFiles({ projectId: "no-project", chatId: "${chat.id}" })`);
    assert.ok(JSON.stringify(files).includes("answer.txt"));
    writeFileSync("/work/first", first);
    await js(`${await element(".pearl textarea:enabled")}.focus()`);
    for (const type of ["keyDown", "keyUp"]) web.sendInputEvent({ type, keyCode: "n", modifiers: ["control"] });
    assert.equal(await js(`${await element(".tray-picker")}.innerText.trim()`), "No project");
    const second = await send("Second question");
    assert.notEqual(first, second);
    assert.ok(!existsSync(second + "/answer.txt"));
    const chats = await js("klein.listChats()");
    assert.equal(chats.length, 2);
    assert.ok(chats.every(chat => chat.projectId === "no-project" && !chat.worktree));
    await js("void klein.reload()");
    return;
  }
  await visible("Second question");
  if (!existsSync("/work/reloaded")) {
    await element('#chats-sidebar .row[data-active=true][title^="Second question"]');
    assert.deepEqual(await js("klein.bootstrap().then(data => data.projects)"), []);
    assert.equal(await js('document.querySelectorAll("#chats-sidebar .row").length'), 2);
    await js(`${await element('#chats-sidebar .row[title^="First question"]')}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))`);
    await js('Array.from(document.querySelectorAll(".menu-item")).find(item => item.textContent.trim() === "Close").click()');
    await settled();
    await element('.list-drawers [data-saved-chat][title^="First question"]');
    for (let i = 0; i < 50; i++) {
      if (await js("klein.bootstrap().then(data => data.layout.tabs.length === 1)")) break;
      await wait(50);
    }
    writeFileSync("/work/reloaded", String(process.pid));
    app.relaunch();
    app.quit();
    return;
  }
  assert.notEqual(readFileSync("/work/reloaded", "utf8"), String(process.pid));
  await settled();
  const saved = await element('.list-drawers [data-saved-chat][title^="First question"]');
  await js(`${saved}.click()`);
  // Opened, it is active again, in the list above the settled ones.
  await element('#chats-sidebar > .list-scroll .row[data-active=true][title^="First question"]');
  const cwd = await send("Still here", "First question");
  assert.equal(cwd, readFileSync("/work/first", "utf8"));
  assert.equal(readFileSync(cwd + "/answer.txt", "utf8"), "kept");
  assert.deepEqual(await js("klein.bootstrap().then(data => data.projects)"), []);
  const { id } = (await js("klein.listChats()")).find(chat => chat.title === "First question");
  const fork = await js(`klein.forkChat({chatId: "${id}", throughTurnId: null, timeline: []})`);
  assert.equal(fork.projectId, "no-project");
  await js(`klein.deleteChat("${id}")`);
  const resumed = await js(`klein.startSession({chatId: "${fork.id}", projectId: "no-project", connectionId: "local", provider: "pi"})`);
  assert.equal(resumed.cwd, cwd);
  await js(`klein.deleteChat("${fork.id}")`);
  assert.equal(readFileSync(cwd + "/answer.txt", "utf8"), "kept");
  pass();
};
