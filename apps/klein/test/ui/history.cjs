// Loaded by restart.sh history: a chat from before the databases, its long texts read when a row opens, and a turn saved beside them.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

const CHAT = "40af1cb3-5a0c-4d9a-84fb-465d65f21181";
const DEEP = "needle in the very middle";

exports.run = async ({ web, js, visible, pass }) => {
  if (!web.debugger.isAttached()) web.debugger.attach();
  // Nothing in the test display focuses windows; the page has to think it is in front.
  await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  async function until(check, what = check) {
    for (let i = 0; i < 150; i++) {
      const got = await (typeof check === "string" ? js(check) : check());
      if (got) return got;
      await wait(75);
    }
    throw new Error(`Missing ${what} in ${await js("document.body.innerText.slice(0,900)")}`);
  }
  const field = '[...document.querySelectorAll(".pearl textarea:enabled")].find(e => e.checkVisibility())';
  const press = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const inDatabase = (query, ...values) => {
    const database = new DatabaseSync("/work/profile/timelines.db", { readOnly: true });
    try { return database.prepare(query).all(...values); } finally { database.close(); }
  };
  const items = () => inDatabase("SELECT row, item FROM rows JOIN timelines ON timelines.id = timeline WHERE chat = ? ORDER BY row", CHAT)
    .map(({ row, item }) => ({ row, ...JSON.parse(item) }));
  /** Everything folded in the thread, opened. */
  const unfold = async (selector) => {
    await until(`document.querySelectorAll(${JSON.stringify(selector)}).length > 0`, selector);
    await js(`document.querySelectorAll(${JSON.stringify(selector + '[aria-expanded="false"]')}).forEach(e => e.click())`);
  };

  await visible("All fixed");
  await until(`!!${field}`, "composer");
  const again = existsSync("/work/restarted");
  if (!again) {
    const saved = items();
    assert.deepEqual(saved.map((item) => item.kind), ["user", "tool", "changes", "assistant"]);
    assert.ok(saved[1].output.length <= 200, "long output is kept apart");
    assert.ok(existsSync(`/work/profile/timelines/${CHAT}.json`), "the old file stays");
    // Opening it changed nothing.
    await wait(1500);
    assert.deepEqual(items(), saved);
    console.log("Read an older Klein's chat in, and saved nothing for looking at it");
  } else {
    await visible("echo: and now this");
    console.log("Restarted with the new turn after it");
  }

  await unfold(".turnwork-head button, button.turnwork-head");
  await unfold(".work-entry-row");
  await until(`document.querySelector(".tool-output")?.innerText.includes("line 0 ") && document.querySelector(".tool-output").innerText.includes("the last line")`, "the whole output");
  await unfold(".changes-toggle");
  await until('!!document.querySelector(".changes-files .file-diff-row button, .changes-files button")', "the changed file");
  await js('document.querySelector(".changes-files button").click()');
  await until('document.querySelector(".changes-files").innerText.includes("changed line 299")', "the whole diff");
  console.log("Opened a row and a diff in full");

  // Folded again, find still reaches what the rows leave out.
  await js('document.querySelectorAll(\'.work-entry-row[aria-expanded="true"], .changes-toggle[aria-expanded="true"]\').forEach(e => e.click())');
  web.sendInputEvent({ type: "keyDown", keyCode: "F", modifiers: ["control"] });
  web.sendInputEvent({ type: "keyUp", keyCode: "F", modifiers: ["control"] });
  await until('!!document.querySelector(".find-bar input")', "the find bar");
  await js('document.querySelector(".find-bar input").focus()');
  await web.insertText(DEEP);
  await until(`document.querySelector(".tool-output")?.innerText.includes(${JSON.stringify(DEEP)})`, "the match shown");
  assert.match(await js('document.querySelector(".find-bar").innerText'), /1\s*(of|\/)\s*1/);
  web.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  web.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
  await until('!document.querySelector(".find-bar input")', "find closed");
  await wait(300);
  assert.ok(await js(`document.querySelector(".tool-output")?.innerText.includes(${JSON.stringify(DEEP)})`), "the open row stays whole");
  console.log("Found text inside a folded row");
  if (again) return pass();

  const before = items();
  await js(`${field}.focus()`);
  await web.insertText("and now this");
  await until(`!!document.querySelector('.send-button[aria-label="Send"]:enabled')`, "Send");
  for (const kind of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type: kind, keyCode: "Return" });
  await visible("echo: and now this");
  await until(() => items().length > before.length, "the turn saved");
  await wait(1200);
  const after = items();
  assert.deepEqual(after.slice(0, before.length), before, "the saved rows stay as they were");
  assert.equal(inDatabase("SELECT count(*) AS n FROM bodies")[0].n, 2);
  const chats = new DatabaseSync("/work/profile/chats.db", { readOnly: true });
  assert.equal(chats.prepare("SELECT text FROM messages ORDER BY id DESC LIMIT 1").get().text, "echo: and now this");
  chats.close();
  const workspace = JSON.parse(readFileSync("/work/profile/workspace.json", "utf8"));
  assert.equal(workspace.version, 3);
  assert.deepEqual(workspace.chats, []);
  assert.ok(readdirSync("/work/profile").includes("workspace.json.before-sqlite"));
  console.log("Saved the new turn beside the old rows");
  writeFileSync("/work/restarted", "1");
  await js("void klein.restart()");
};
