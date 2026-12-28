// Loaded by restart.sh attention: approvals, results and drafts across two chats and a relaunch.
const { app } = require("electron");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");

const FIRST = "40af1cb3-5a0c-4d9a-84fb-465d65f21181";
const SECOND = "40af1cb3-5a0c-4d9a-84fb-465d65f21182";

exports.run = async ({ web, js, visible, pass }) => {
  if (!web.debugger.isAttached()) web.debugger.attach();
  // Nothing in the test display focuses windows; the page has to think it is in front.
  await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  async function until(code, what = code) {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return;
      await wait(75);
    }
    throw new Error(`Missing ${what} in ${await js("document.body.innerText.slice(0,900)")}`);
  }
  async function capture(name) {
    await wait(350);
    mkdirSync("/work/shots", { recursive: true });
    writeFileSync(`/work/shots/${name}.png`, (await web.capturePage()).toPNG());
  }
  const button = (label) => `Array.from(document.querySelectorAll("button")).find(e => e.checkVisibility() && ((e.matches(".menu-item") ? [...e.childNodes].find(n => n.nodeType === 3) : e).textContent.trim() === ${JSON.stringify(label)} || e.ariaLabel === ${JSON.stringify(label)}))`;
  const press = async (label) => { await until(`!!${button(label)}`, label); await js(`${button(label)}.click()`); };
  const row = (id) => `document.querySelector('#chats-sidebar [data-shelf-id="${id}"]')`;
  const open = async (id) => {
    await js(`${row(id)}.click()`);
    await until(`${row(id)}?.dataset.active === "true"`, `open ${id}`);
  };
  const session = (chatId) => js(`klein.startSession({chatId:"${chatId}",projectId:"test",connectionId:"local",provider:"pi"})`);
  const field = '[...document.querySelectorAll(".pearl textarea:enabled")].find(e => e.checkVisibility())';
  const type = async (text) => { await until(`!!${field}`, "composer"); await js(`${field}.focus()`); await web.insertText(text); };
  const asking = '[data-shelf="Needs you"] [data-shelf-id="two"]';

  if (!existsSync("/work/seeded")) {
    writeFileSync("/work/seeded", "1");
    const seen = Date.now() - 3 * 86_400_000;
    await until(`!!${field}`, "live chat");
    // The message box is there before the agent is, and Klein won't reload while a chat starts.
    await session(FIRST);
    // After the page has noted, on its way out, that the chat was just seen.
    await js(`addEventListener("pagehide", () => localStorage.setItem("klein.chats.visits.v1", ${JSON.stringify(JSON.stringify({ [FIRST]: { seen } }))}))`);
    // Klein won't reload while a chat's agent is still starting.
    await wait(2000);
    await js("void klein.reload()");
    return;
  }
  if (!existsSync("/work/quit")) {
    // Back after three days: what was asked, how it went and what is next, gone once dismissed.
    await visible("Last here");
    // Its three rows, read as one text.
    const line = await js(`(() => {
      const [asked, ended, next] = [...document.querySelectorAll(".return-line dd")].map((row) => row.firstElementChild.innerText);
      return document.querySelector(".return-since").innerText + ". You asked " + asked + ". " + ended + ". Next: " + next;
    })()`);
    assert.match(line, /3d ago|3 days ago/);
    assert.match(line, /You asked Fix the login redirect\. Finished, 2 files, tests passed\. Next: Update the docs/);
    // How the tests went stands by the files, and opens the run it speaks of.
    assert.match(await js('document.querySelector(".changes-head").innerText'), /2 files changed[\s\S]*Tests passed[\s\S]*Review changes/);
    assert.doesNotMatch(await js('document.querySelector(".changes-head").innerText'), /Undo/, "No checkpoint, no undo");
    assert.doesNotMatch(await js('document.querySelector(".turnwork-head").innerText'), /tests/);
    await js('document.querySelector("button.changes-tests").click()');
    await until(`[...document.querySelectorAll('[data-call] .tool-command')].some((e) => e.checkVisibility() && e.textContent === "pnpm test")`, "the test run");
    await js('document.querySelector(".turnwork-head").click()');
    await capture("return-line");
    await press("Dismiss");
    await until('!document.querySelector(".return-line")', "dismissed line");

    // A chat in the background asks; it shows first in the list and answers for the whole project.
    const two = (await session(SECOND)).sessionId;
    const ask = (command) => js(`klein.prompt("${two}", { text: ${JSON.stringify("ask: " + command)}, attachments: [] })`);
    await open("two");
    await open("tab");
    await ask("pnpm test");
    await until(`document.querySelector('${asking}')?.innerText.includes("Approval")`, "Needs you row");
    assert.match(await js(`${row("two")}.querySelector(".row-line").textContent`), /pnpm test/);
    await capture("needs-you-projects");
    // Ctrl+Enter sends from the chat on screen and goes to the one that asks. A second press lands
    // on its request before anyone could read it, and must not allow it.
    const sendAway = () => { for (const kind of ["keyDown", "keyUp"]) web.sendInputEvent({ type: kind, keyCode: "Return", modifiers: ["control"] }); };
    const on = (id) => until(`${row(id)}?.dataset.active === "true"`, `${id} on screen`);
    await type("Thanks, that is all");
    sendAway();
    await on("two");
    sendAway();
    await wait(700);
    assert.match(await js(`${row("two")}.innerText`), /Approval/);
    await press("More ways to allow");
    await until(`!!${button("Allow in this project")}`, "project choice");
    await capture("allow-in-project");
    await press("Allow in this project");
    await visible("Allowed in this project");
    await visible("permission allow");
    const allowed = () => js('klein.bootstrap().then(info => info.projects[0].allowedCommands)');
    assert.deepEqual(await allowed(), ["pnpm test"]);

    // The same command no longer asks. Another one does, and can't be allowed that widely.
    await open("tab");
    await ask("pnpm test");
    await until(`!!document.querySelector('[data-shelf="Done"] [data-shelf-id="two"]')`, "a chat to read");
    await capture("ready-to-review");
    // With nobody asking, what is done comes next.
    await type("And one more thing");
    sendAway();
    await on("two");
    await open("tab");
    assert.equal(await js('klein.chatHistory("' + SECOND + '").then(h => h.transcript.filter(m => m.text === "permission allow").length)'), 2);
    await ask("git push");
    await until(`document.querySelector('${asking}')?.innerText.includes("Approval")`, "second approval");
    await open("two");
    await press("More ways to allow");
    await until(`!!${button("Allow for this chat")}`, "chat choice");
    assert.equal(await js(`!!${button("Allow in this project")}`), false);
    await js('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
    await press("Deny");
    await visible("Denied");

    // Settings takes it back.
    await assert.rejects(js('klein.updateProject("test", { allowedCommands: ["pnpm test", "git push"] })'));
    await js('klein.updateProject("test", { allowedCommands: [] })');
    assert.equal(await allowed(), undefined);

    // An unsent message and a stash outlive a quit.
    await open("tab");
    await type("Set aside for later");
    for (const kind of ["keyDown", "keyUp"]) web.sendInputEvent({ type: kind, keyCode: "s", modifiers: ["control"] });
    await until(`${field}.value === ""`, "stashed message");
    await type("Half a thought");
    writeFileSync("/work/quit", String(process.pid));
    app.relaunch();
    app.quit();
    return;
  }
  assert.notEqual(readFileSync("/work/quit", "utf8"), String(process.pid));
  await until(`${field}?.value === "Half a thought"`, "restored draft");
  await until('document.querySelector(".stash-badge")?.checkVisibility()', "restored stash");
  await capture("restored-draft");
  await js('document.querySelector(".stash-badge").click()');
  await visible("Set aside for later");
  assert.equal(await js('!!document.querySelector(".return-line")'), false);
  pass();
};
