// Loaded by restart.sh accounts: a plan runs out, another account is added and
// labelled, and every chat goes on with it. Klein, its engine and its account
// store are real; the agents and their sign-ins are accounts-agents.mjs.
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { BrowserWindow } = require("electron");

const OWN = "sam@example.com";
const OTHER = "sam@studio.example";
const THIRD = "sam@third.example";
const TEAM = "sam@team.example";

exports.run = async ({ web, js, visible, pass }) => {
  if (!web.debugger.isAttached()) web.debugger.attach();
  await web.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  const win = BrowserWindow.fromWebContents(web);
  win.setSize(1180, 820);
  mkdirSync("/work/shots", { recursive: true });
  let shots = 0;
  const shot = async (name) => {
    await wait(450);
    writeFileSync(`/work/shots/accounts-${String(++shots).padStart(2, "0")}-${name}.png`, (await web.capturePage()).toPNG());
  };
  // A short film of the flow for a pull request, as numbered frames.
  let filming = process.env.UI_FILM === "1";
  void (async () => {
    if (filming) mkdirSync("/work/shots/film", { recursive: true });
    while (filming) {
      writeFileSync(`/work/shots/film/${Date.now()}.jpg`, (await web.capturePage()).toJPEG(92));
      await wait(30);
    }
  })();
  const pause = () => filming ? wait(1100) : undefined;
  async function until(check, what) {
    for (let i = 0; i < 200; i++) {
      const got = await (typeof check === "string" ? js(check) : check());
      if (got) return got;
      await wait(50);
    }
    await shot("missing");
    throw new Error(`Missing ${what ?? check} in ${await js("document.body.innerText.slice(0,1500)")}`);
  }
  const agents = () => (existsSync("/work/agents") ? readFileSync("/work/agents", "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const shown = '([...document.querySelectorAll(".thread")].find(e => e.checkVisibility())?.innerText ?? "")';
  const page = '(document.querySelector(".accounts-section")?.innerText ?? "")';
  const field = '[...document.querySelectorAll(".pearl textarea:enabled")].find(e => e.checkVisibility())';
  const row = (id) => `document.querySelector('#chats-sidebar [data-shelf-id="${id}"]')`;
  const button = (name, scope = "document") => `[...${scope}.querySelectorAll("button, a.btn")].find(e => e.checkVisibility() && !e.disabled && (e.getAttribute("aria-label") ?? e.textContent.trim()) === ${JSON.stringify(name)})`;
  const click = async (name, scope) => { await until(`!!${button(name, scope)}`, `button ${name}`); await js(`${button(name, scope)}.click()`); };
  const item = async (name) => {
    const target = `[...document.querySelectorAll('[role="menuitem"]')].find(e => e.textContent.trim() === ${JSON.stringify(name)})`;
    await until(`!!${target}`, `menu item ${name}`);
    await js(`${target}.click()`);
  };
  const open = async (id) => { await until(`!!${row(id)}`, `row ${id}`); await js(`${row(id)}.click()`); await until(`${row(id)}?.dataset.active === "true"`, `open ${id}`); };
  const press = async (keyCode) => { for (const type of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type, keyCode }); await wait(80); };
  async function send(text) {
    await until(`!!${field}`, "composer");
    await js(`${field}.focus()`);
    await web.insertText(text);
    await until(`!!document.querySelector('.send-button[aria-label="Send"]:enabled')`, "Send");
    await press("Return");
  }
  const usedUp = (accounts) => writeFileSync("/work/used-up", JSON.stringify(accounts));
  const signInAs = (email) => writeFileSync("/work/browser", email);
  const signIns = () => readFileSync("/work/sign-ins", "utf8").trim().split("\n");

  // Two chats on the one account there is. Its plan runs out in the first.
  await visible("Welcome back");
  await open("two");
  await send("Rename the settings module");
  await until(`${shown}.includes("Done: Rename the settings module")`);
  await open("tab");
  const later = Math.round(Date.now() / 1000) + 3 * 3600;
  usedUp({ [OWN]: later });
  await send("Draft the release notes");
  await until(`${shown}.includes("limit is used up")`, "the limit");
  await until(`!!${button("Add another account")}`, "the way on");
  await shot("used-up");
  await pause();
  const before = agents();
  const history = "/home/test/.claude/projects/-work";
  const stuck = readdirSync(history).find((name) => readFileSync(`${history}/${name}`, "utf8").includes("Draft the release notes")).replace(".jsonl", "");

  // One press from there to the sign-in page. Nothing of the first account is touched.
  await click("Add another account");
  await until(`${page}.includes("Sign in to the account in your browser")`, "the sign-in");
  await until(`!!document.querySelector('.accounts-section a[href^="https://claude.ai/"]')`, "the page's address");
  assert.match(signIns().at(-1), /^claude \/home\/test\/\.klein\/accounts\//);
  await shot("signing-in");
  await pause();

  // The browser was still signed in to the first one, so it is the same account again.
  signInAs(OWN);
  await until(`${page}.includes("which Klein already has")`, "the refusal");
  assert.equal(readFileSync("/home/test/.claude/signed-in", "utf8"), OWN);
  await shot("same-account");
  await pause();

  // Cancelling leaves nothing behind.
  await click("Add account for Claude");
  await until(`${page}.includes("Sign in to the account in your browser")`, "the sign-in");
  await click("Cancel");
  await until(`!${page}.includes("in your browser")`, "it to stop");
  assert.equal(await js('document.querySelectorAll(\'.account-group[aria-label="Claude"] .account-row\').length'), 1);

  await click("Add account for Claude");
  await until(`${page}.includes("Sign in to the account in your browser")`, "the sign-in");
  signInAs(OTHER);
  await until(`document.activeElement.matches(".account-label input")`, "the label field");
  await shot("label");
  await pause();
  await click("Work");
  await until(`${page}.includes("Work") && ${page}.includes("In use")`, "the labelled account");
  assert.equal(existsSync(`/home/test/.klein/accounts`) && readdirSync("/home/test/.klein/accounts").filter((name) => /^[0-9a-f-]{36}$/.test(name)).length, 2);

  // The first one gets a label too, typed.
  await click(`More for ${OWN}`);
  await item("Add label");
  await until(`document.activeElement.matches(".account-label input")`, "the label field");
  await web.insertText("Personal");
  await press("Return");
  await until(`/Personal[\\s\\S]*Used up until/.test(${page})`, "both, named");
  await shot("accounts");
  await pause();
  await js('document.querySelector(".accounts-section .disclosure > summary, .accounts-section summary").click()');
  await shot("keys");
  win.setSize(560, 760);
  await shot("narrow");
  win.setSize(1180, 820);

  // The stuck chat is in front, so it starts again by itself. The other one does when it is opened.
  const again = await until(() => agents()[before.length], "the stuck chat's agent again");
  assert.deepEqual([again.account, again.resumed, again.session], [OTHER, true, stuck]);
  web.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
  await until(`!document.querySelector(".accounts-section")`, "settings to close");

  // One press goes on where it stopped, and the chat says with which account.
  await until(`!!${button("Continue with Work")}`, "the way on");
  await shot("continue");
  await pause();
  await click("Continue with Work");
  await until(`${shown}.includes("Done: Draft the release notes")`, "the answer");
  await until(`/Using Work[\\s\\S]*Personal is used up until/.test(${shown})`, "the sign");
  await shot("switched");
  await pause();

  // A third one, unlabelled. When the second runs out, a message moves over to it on its own.
  await js('window.dispatchEvent(new CustomEvent("klein:accounts"))');
  await click("Add account for Claude");
  await until(`${page}.includes("Sign in to the account in your browser")`, "the sign-in");
  signInAs(THIRD);
  await until(`document.activeElement.matches(".account-label input")`, "the label field");
  await press("Escape");
  await until(`${page}.includes("${THIRD}")`, "the third account");
  await press("Escape");
  await until(`!document.querySelector(".accounts-section")`, "settings to close");
  await open("two");
  await send("Now update the imports");
  await until(`${shown}.includes("Done: Now update the imports")`, "the answer on the second account");
  usedUp({ [OWN]: later, [OTHER]: later });
  await send("And run the tests");
  await until(`${shown}.includes("Done: And run the tests")`, "the answer on the third account");
  await until(`/Using sam@third.example[\\s\\S]*Work is used up until/.test(${shown})`, "the sign");
  assert.ok(!(await js(shown)).includes("Retry"));
  assert.equal(agents().at(-1).account, THIRD);
  await shot("switched-by-itself");
  await pause();

  // Left to the user, a chat stops halfway and goes on with the one they say, without doing anything twice.
  await js('window.dispatchEvent(new CustomEvent("klein:accounts"))');
  // The account in use stays the one in use.
  await until(`/${THIRD}\\s+In use/.test(${page})`, "the third account in use");
  await click("Manual");
  await until(`${page}.includes("the chat stops and asks you")`, "what that means");
  await click("Add account for Claude");
  await until(`${page}.includes("Sign in to the account in your browser")`, "the sign-in");
  signInAs(TEAM);
  await until(`document.activeElement.matches(".account-label input")`, "the label field");
  await web.insertText("Team");
  await press("Return");
  await until(`/Team[\\s\\S]*Ready/.test(${page})`, "the fourth account");
  await shot("manual");
  await pause();
  await press("Escape");
  await until(`!document.querySelector(".accounts-section")`, "settings to close");
  usedUp({ [OWN]: later, [OTHER]: later, [THIRD]: later });
  await send("Migrate the five test files");
  await until(`!!${button("Continue with Team")}`, "the way on");
  assert.match(await js(shown), /limit on sam@third\.example is used up/);
  assert.equal(agents().at(-1).account, THIRD);
  await shot("continue-halfway");
  await pause();
  await click("Continue with Team");
  await until(`${shown}.includes("The other three are done too.")`, "the rest of the work");
  await until(`/Using Team[\\s\\S]*sam@third.example is used up until/.test(${shown})`, "the sign");
  assert.deepEqual([agents().at(-1).account, agents().at(-1).resumed], [TEAM, true]);
  await shot("continued");
  await pause();
  // What it had done before is still there, a click away.
  const fold = `[...document.querySelectorAll("button")].filter(e => e.checkVisibility() && /^Worked for/.test(e.textContent)).at(-1)`;
  await js(`${fold}.click()`);
  await until(`${shown}.includes("The first two files are done.")`, "the first half of the work");
  await js(`${fold}.click()`);

  // The model picker has them too, for this chat alone.
  await js(`[...document.querySelectorAll(".model-trigger")].find(e => e.checkVisibility()).click()`);
  await until(`[...document.querySelectorAll(".choice")].some(e => /^Account/.test(e.textContent))`, "the accounts in the picker");
  await press("Up");
  while (!await js(`/^Account/.test(document.querySelector('.choice[data-active="true"]')?.textContent ?? "")`)) await press("Up");
  await press("Right");
  await until(`document.querySelectorAll(".choice-beside .choice").length === 5`, "the four accounts");
  await shot("picker");
  await pause();
  usedUp({ [OWN]: later, [OTHER]: later });
  await js(`[...document.querySelectorAll(".choice-beside .choice")].find(e => e.textContent.startsWith("${THIRD}")).click()`);
  await send("Update the changelog");
  await until(`${shown}.includes("Done: Update the changelog")`, "the answer on the picked account");
  assert.equal(agents().at(-1).account, THIRD);
  await shot("picked");
  await pause();
  filming = false;

  // Every other lab signs in the same way.
  await js('window.dispatchEvent(new CustomEvent("klein:accounts"))');
  for (const [name, program] of [["ChatGPT", "codex"], ["Google", "agy"], ["Cursor", "agent"]]) {
    await click(`Add account for ${name}`);
    await until(() => signIns().at(-1).startsWith(`${program} /home/test/.klein/accounts/`), `${name}'s sign-in`);
    await wait(150);
    signInAs(OTHER);
    await until(`document.activeElement.matches(".account-label input")`, `${name}'s label field`);
    await click("Work");
    await until(`(document.querySelector('.account-group[aria-label="${name}"]').innerText).includes("Work")`, `${name}'s account`);
  }
  await shot("all-labs");

  // Off, it isn't used; removed, it is gone and its folder stays.
  await js(`[...document.querySelectorAll('.account-group[aria-label="ChatGPT"] [aria-haspopup="menu"]')].at(-1).click()`);
  await item("Turn off");
  await until(`document.querySelector('.account-group[aria-label="ChatGPT"]').innerText.includes("Off")`, "it off");
  await js(`[...document.querySelectorAll('.account-group[aria-label="ChatGPT"] [aria-haspopup="menu"]')].at(-1).click()`);
  await item("Remove");
  await click("Remove", 'document.querySelector(".dialog-actions")');
  await until(`document.querySelectorAll('.account-group[aria-label="ChatGPT"] .account-row').length === 1`, "it gone");
  console.log("A used-up plan, a second account, its label, and chats that go on with it");
  pass();
};
