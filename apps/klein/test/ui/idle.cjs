// Loaded by restart.sh idle: agents end once idle and off screen, unseen, and come back when needed.
const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");

const chat = (n) => `40af1cb3-5a0c-4d9a-84fb-465d65f2118${n}`;

exports.run = async ({ web, js, visible, pass }) => {
  if (!web.debugger.isAttached()) web.debugger.attach();
  // Nothing in the test display focuses windows; the page has to think it is in front.
  await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  async function until(check, what) {
    for (let i = 0; i < 200; i++) {
      const got = await (typeof check === "string" ? js(check) : check());
      if (got) return got;
      await wait(50);
    }
    throw new Error(`Missing ${what ?? check} in ${await js("document.body.innerText.slice(0,900)")}`);
  }
  const agents = () => (existsSync("/work/agents") ? readFileSync("/work/agents", "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const running = (pid) => {
    try { return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; }
  };
  const row = (id) => `document.querySelector('#chats-sidebar [data-shelf-id="${id}"]')`;
  const field = '[...document.querySelectorAll(".pearl textarea:enabled")].find(e => e.checkVisibility())';
  const shown = '[...document.querySelectorAll(".thread")].find(e => e.checkVisibility())?.innerText ?? ""';
  const sidebar = () => js('document.querySelector("#chats-sidebar").innerText');
  async function open(id) {
    await until(`!!${row(id)}`, `row ${id}`);
    await js(`${row(id)}.click()`);
    await until(`${row(id)}?.dataset.active === "true"`, `open ${id}`);
  }
  const composer = () => until(`!!${field}`, "composer");
  async function type(text) {
    await composer();
    await js(`${field}.focus()`);
    await web.insertText(text);
  }
  async function say(text, after = "") {
    await type(text);
    await until(`!!document.querySelector('.send-button[aria-label="Send"]:enabled')`, "Send");
    for (const kind of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type: kind, keyCode: "Return" });
    await until(`(${shown}).includes(${JSON.stringify("echo: " + after + text)})`, `answer to ${text}`);
  }
  const times = (text, part) => text.split(part).length - 1;

  await visible("Welcome back");
  await say("first");
  const [first] = agents();
  await open("two");
  await say("second");
  const second = agents().at(-1);
  await type("Unsent draft");
  await open("three");
  await say("serve");
  const third = agents().at(-1);
  await open("four");
  await say("wake");
  const fourth = agents().at(-1);
  await open("tab");
  const before = await sidebar();
  assert.equal(new Set([first, second, third, fourth].map(({ pid }) => pid)).size, 4);

  // Only the second chat's agent has nothing to do and nobody looking.
  await until(() => !running(second.pid), "the second agent to end");
  await wait(3000);
  assert.deepEqual([first, third, fourth].map(({ pid }) => running(pid)), [true, true, true]);
  assert.equal(await sidebar(), before);
  assert.doesNotMatch(await js("document.body.innerText"), /has ended|Resume/);
  assert.equal(agents().length, 4);
  console.log("Ended the idle agent alone, with nothing to see");

  // It comes back with its conversation, its draft and its own session.
  await open("two");
  await composer();
  assert.equal(await js(`${field}.value`), "Unsent draft");
  const back = await until(() => agents()[4], "the agent started again");
  assert.equal(back.session, second.session);
  assert.equal(back.resumed, true);
  await say(" again", "Unsent draft");
  const text = await js(shown);
  assert.equal(times(text, "echo: second"), 1);
  assert.equal(times(text, "echo: Unsent draft again"), 1);
  assert.equal(agents().length, 5);
  console.log("Opened it again as it was");

  // Another chat's agent writes to it while it sleeps.
  await open("tab");
  await until(() => !running(back.pid), "the second agent to end again");
  await say(`tell ${chat(2)} hello from the first`);
  assert.doesNotMatch(readFileSync("/work/told", "utf8"), /error/i);
  await until(async () => (await js(`klein.chatHistory("${chat(2)}")`)).transcript.at(-1).text.includes("hello from the first"), "the message answered");
  assert.equal(await js(`${row("tab")}.dataset.active`), "true");
  await open("two");
  await composer();
  // The old chat can be visible while its newer history is loading.
  await until(`(${shown}).includes("Welcome back") && (${shown}).includes("hello from the first")`, "the updated chat");
  const heard = await js(shown);
  for (const part of ["echo: second", "echo: Unsent draft again"]) assert.equal(times(heard, part), 1, part);
  assert.equal(times(heard, "hello from the first"), 2);
  assert.equal(agents().at(-1).session, second.session);
  console.log("Another chat's message woke it");

  // Put away while it works, a chat keeps its agent and returns with the answer.
  const { pid: busy } = agents().at(-1);
  await type("slow one");
  await until(`!!document.querySelector('.send-button[aria-label="Send"]:enabled')`, "Send");
  for (const kind of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type: kind, keyCode: "Return" });
  await until(`!!${row("two")}?.querySelector(".spin") || !!document.querySelector('.send-button[aria-label="Stop"]')`, "it at work");
  web.send("klein:menu", "close-tab");
  await until(async () => (await sidebar()).includes("Archived, still working"), "the note");
  assert.equal(await js(`!!${row("two")}`), false);
  assert.equal((await js("klein.bootstrap()")).chats.find(({ id }) => id === chat(2)).archived, true);
  await until(`${row("two")}?.dataset.unread === "true"`, "it back, unread");
  assert.equal(running(busy), true);
  await open("two");
  await until(`(${shown}).includes("echo: slow one")`, "its answer");
  console.log("Archived at work, it came back with the answer");
  await open("tab");

  // The server it started is gone, so the third agent may go too.
  process.kill(Number(readFileSync("/work/served", "utf8")));
  await until(() => !running(third.pid), "the third agent to end");
  assert.equal(running(fourth.pid), true);

  // Opened or written to at any moment around its end, every prompt gets one answer.
  let seed = 7;
  for (let round = 0; round < 8; round++) {
    seed = (seed * 16807) % 2147483647;
    await open("three");
    await say(`round ${round}`);
    await open("tab");
    await wait(1600 + (seed % 1100));
  }
  await open("three");
  await composer();
  await until(`(${shown}).includes("Welcome back") && (${shown}).includes("echo: round 7")`, "the whole chat");
  const rounds = await js(shown);
  for (let round = 0; round < 8; round++) assert.equal(times(rounds, `echo: round ${round}`), 1, `round ${round}`);
  const { transcript } = await js(`klein.chatHistory("${chat(3)}")`);
  assert.equal(transcript.filter(({ text }) => text.startsWith("echo: round")).length, 8);
  const starts = () => agents().filter(({ session }) => session === third.session);
  await until(() => starts().filter(({ pid }) => running(pid)).length === 1, "one agent for the open chat");
  console.log(`8 prompts around the end of an agent, ${starts().length} starts, all answered once`);
  pass();
};
