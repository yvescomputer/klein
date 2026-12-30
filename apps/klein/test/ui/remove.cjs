// Loaded by restart.sh remove: removing a project ends its agents, one at work
// and one that asks, and deletes nothing.
const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");

exports.run = async ({ web, js, visible, pass }) => {
  if (!web.debugger.isAttached()) web.debugger.attach();
  await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  async function until(check, what) {
    for (let i = 0; i < 200; i++) {
      const got = await (typeof check === "string" ? js(check) : check());
      if (got) return got;
      await wait(50);
    }
    throw new Error(`Missing ${what ?? check} in ${await js("document.body.innerText.slice(0,900)")}`);
  }
  const running = () => readFileSync("/work/agents", "utf8").trim().split("\n").map((line) => JSON.parse(line).pid).filter((pid) => {
    try { return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; }
  });
  const row = (id) => `document.querySelector('#chats-sidebar [data-shelf-id="${id}"]')`;
  const field = '[...document.querySelectorAll(".pearl textarea:enabled")].find(e => e.checkVisibility())';
  const shown = '[...document.querySelectorAll(".thread")].find(e => e.checkVisibility())?.innerText ?? ""';
  async function open(id) {
    await until(`!!${row(id)}`, `row ${id}`);
    await js(`${row(id)}.click()`);
    await until(`${row(id)}?.dataset.active === "true"`, `open ${id}`);
  }
  async function send(text) {
    await until(`!!${field}`, "composer");
    await js(`${field}.focus()`);
    await web.insertText(text);
    await until(`!!document.querySelector('.send-button[aria-label="Send"]:enabled')`, "Send");
    for (const kind of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type: kind, keyCode: "Return" });
  }
  async function press(label) {
    const button = `[...document.querySelectorAll("button, [role=menuitem]")].find((e) => e.textContent.startsWith(${JSON.stringify(label)}))`;
    await until(`!!${button}`, label);
    await js(`${button}.click()`);
  }
  const saved = () => js("klein.bootstrap()");

  await visible("Welcome back");
  await send("first");
  await until(`(${shown}).includes("echo: first")`, "an answer");
  await open("two");
  await send("ask");
  await until('document.body.innerText.includes("Needs you")', "its question");
  await open("three");
  await send("work");
  await until(() => existsSync("/work/working"), "the prompt to reach its agent");
  await until(`[...document.querySelectorAll('.send-button[aria-label="Stop"]')].some((e) => e.checkVisibility())`, "it at work");
  // The first, idle, may have ended by itself.
  assert.ok(running().length >= 2);

  await press("Projects");
  const head = '[...document.querySelectorAll(".list-project button")].find((e) => e.textContent.startsWith("Test"))';
  await until(`!!${head}`, "the project");
  await js(`${head}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 60, clientY: 300 }))`);
  await press("Remove project");
  await until('document.querySelector("[role=alertdialog]")?.innerText.includes("One of its chats is still working. One of its chats is waiting for your answer.")', "the question");
  await press("Stop and remove");
  await until(() => running().length === 0, "every agent to end");
  // Whatever they still had to say doesn't bring them back.
  await wait(2000);
  const gone = await saved();
  assert.deepEqual(gone.projects, []);
  assert.deepEqual(gone.removedProjects.map(({ project }) => project.id), ["test"]);
  assert.deepEqual(gone.chats.map(({ archived }) => archived), [true, true, true, true]);
  console.log("Removed the project, its agents ended and its chats are archived");

  web.send("klein:menu", "reopen-tab");
  await until(async () => (await saved()).chats.every(({ archived }) => archived !== true), "the chats back");
  await until(`(${shown}).includes("work")`, "the chat that was open");
  await send("again");
  await until(`(${shown}).includes("echo: again")`, "an answer once it is back");
  console.log("It came back whole, and its agent answers");
  pass();
};
