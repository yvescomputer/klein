// Offline, synthetic first launch. The renderer, settings IPC and setup service
// are real. The accounts are not: the agents and their installer are stand-ins
// in a throwaway home, and nothing here can reach a provider.
const assert = require("node:assert/strict");
const { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { app, shell } = require("electron");
const saved = require("./saved.cjs");

const bin = "/home/test/.local/bin";
const mark = "/home/test/.signed-in";
/** What a second person's sign-in leaves in the folder of its own account. */
const second = "/home/test/.second";
const program = (path, body) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
};
mkdirSync(bin, { recursive: true });
// Stands in for the download of `curl … | sh`: a script that puts a sample agent in the home.
program(`${bin}/curl`, `cat <<'INSTALL'
echo "Downloading Codex 9.9.9"; sleep 0.6; echo "Installing to ~/.local/bin"; sleep 0.6
cat > ${bin}/codex <<'CODEX'
#!/bin/sh
case "$*" in
  --version) echo "codex-cli 9.9.9";;
  "login status") if [ -n "$CODEX_HOME" ]; then [ -e "$CODEX_HOME/auth.json" ]; exit; fi
    if [ -e ${mark} ]; then echo "Logged in using ChatGPT"; else echo "Not logged in"; exit 1; fi;;
  login) if [ -n "$CODEX_HOME" ]; then
      echo "https://auth.openai.com/authorize?state=second"
      i=0; while [ ! -e ${second} ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done
      cat ${second} > "$CODEX_HOME/auth.json"; exit; fi
    echo "If your browser did not open, visit:"; echo "https://auth.openai.com/authorize?state=sample"
    i=0; while [ ! -e ${mark} ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done;;
esac
CODEX
chmod +x ${bin}/codex; echo "Codex 9.9.9 installed"
INSTALL`);
// Only these are on PATH, so an agent or editor installed on the host is never found.
const tools = "/home/test/tools";
mkdirSync(tools);
for (const name of ["sh", "cat", "sleep", "chmod"]) symlinkSync(`/usr/bin/${name}`, `${tools}/${name}`);
program(`${tools}/code`, "exit 0");
process.env.PATH = `${bin}:${tools}`;
process.env.SHELL = "/bin/sh";
writeFileSync("/home/test/.profile", `export PATH=${process.env.PATH}\n`);

const opened = [];
shell.openExternal = async (url) => { opened.push(url); };

app.once("browser-window-created", (_, win) => {
  win.webContents.once("did-finish-load", () => {
    run(win).then(() => app.exit(0), error => {
      console.error(error);
      app.exit(1);
    });
  });
});

async function run(win) {
  const web = win.webContents;
  const js = script => web.executeJavaScript(script);
  const { checkAccessibility, failures } = await require("./axe.cjs")(js);
  async function until(description, check) {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await wait(75);
    }
    throw new Error(`${description}: ${await js('document.querySelector(".onb")?.innerText ?? "no welcome"')}`);
  }
  async function key(keyCode, modifiers = []) {
    for (const type of ["keyDown", "keyUp"]) web.sendInputEvent({ type, keyCode, modifiers });
    await wait(100);
  }
  const has = (selector, text) => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(el => el.textContent.includes(${JSON.stringify(text)}))`);
  const focused = () => js("document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.replace('↵', '').trim()");
  /** Tab to a control by name, the way a keyboard user gets there. */
  async function tabTo(name) {
    for (let i = 0; i < 30; i++) {
      if (await focused() === name) return;
      await key("Tab");
    }
    throw new Error("Could not reach " + name + " with Tab");
  }
  let shot = 0;
  async function look(name) {
    await wait(420);
    assert.ok(await js(`Array.from(document.querySelectorAll(".onb-stage, .onb-foot, .onb-top"))
      .every(el => el.clientWidth >= el.scrollWidth - 1)`), name + " overflowed horizontally");
    await checkAccessibility(name, ".onb");
    await picture(name);
  }
  async function picture(name) {
    const image = await web.capturePage();
    writeFileSync(`/work/shots/onboarding-${String(++shot).padStart(2, "0")}-${name}.png`, image.toPNG());
  }
  async function step(name) {
    await until("Focus did not reach " + name, () => js(
      `document.activeElement.matches(".onb-stage") && document.querySelector('.onb [aria-current="step"]').textContent === ${JSON.stringify(name)}`,
    ));
  }
  // A short film of the flow for a pull request, as numbered frames.
  let filming = process.env.UI_FILM === "1";
  const frames = (async () => {
    if (!filming) return;
    mkdirSync("/work/shots/film", { recursive: true });
    for (let i = 0; filming; i++) {
      const image = await web.capturePage();
      writeFileSync(`/work/shots/film/${String(i).padStart(5, "0")}-${Date.now()}.jpg`, image.toJPEG(92));
      await wait(30);
    }
  })();
  const pause = () => filming ? wait(900) : undefined;

  const settings = () => saved().settings;
  win.setSize(1080, 850);
  await until("The opening did not take focus", () => js('document.activeElement.matches(".onb-opening")'));
  await wait(1200);
  await checkAccessibility("Opening", ".onb");
  writeFileSync("/work/shots/onboarding-Opening.png", (await web.capturePage()).toPNG());
  await key("Enter");
  await wait(900);
  await step("Welcome");
  await until("Detection did not finish", () => has(".onb-found", "connect an account"));
  await look("welcome");
  await pause();
  await key("Tab");
  assert.ok(await js('document.activeElement.matches(".onb-sharing input:checked")'), "Expected the opt-out first");
  await key("Space");
  await until("Telemetry choice was not saved", () => settings().telemetryEnabled === false);
  await pause();

  if (!filming) win.setSize(720, 550);
  await key("Tab");
  assert.ok(await js('document.activeElement.matches(".onb-card input:checked")'), "Expected the current appearance");
  if (!filming) {
    await key("Right");
    await until("Appearance change was not saved", () => settings().theme === "dark");
    assert.equal(await js('document.querySelector(".onb-sharing input").checked'), false);
  }
  await key("Tab");
  assert.equal(await focused(), "Get started");
  await key("Space");
  await step("Account");
  win.setSize(1080, 850);
  assert.ok(await has(".onb-title", "Which account do you use?"), "Claimed an account without one");
  assert.equal(await js('document.querySelectorAll(".onb-agent").length'), 6);
  await look("accounts");
  await pause();
  if (!filming) {
    // Leaving it for later isn't the end of it: the empty chat leads back here.
    await tabTo("Set up later");
    await key("Space");
    await until("The empty chat did not offer setup", () => has(".agent-help button", "Connect an account"));
    await wait(300);
    await picture("later");
    await js('[...document.querySelectorAll(".agent-help button")].find(el => el.textContent === "Connect an account").click()');
    await step("Account");
  }

  // Installing: the command is on screen first, and nothing runs until it is agreed to.
  await tabTo("Set up ChatGPT");
  await key("Space");
  await look("install");
  assert.equal(await js('document.querySelector(".onb-step .onb-command-text").textContent'), "curl -fsSL https://chatgpt.com/codex/install.sh | sh");
  assert.ok(!existsSync(`${bin}/codex`), "Installed before it was confirmed");
  await tabTo("Install Codex");
  await pause();
  await key("Space");
  await until("The installer's progress did not show", () => has(".onb-output pre", "Downloading Codex"));
  await picture("installing");
  await until("Sign-in did not follow the install", () => has(".onb-step-text", "Klein never sees your password"));
  assert.ok(!existsSync(mark), "Signed in without being asked");

  // Signing in: Klein offers the provider's page and waits for the browser.
  await until("The keyboard did not move on to Sign in", async () => await focused() === "Sign in");
  await look("sign-in");
  await pause();
  await key("Space");
  await until("No sign-in page was offered", () => has(".onb-run a", "Open sign-in page"));
  await look("waiting");
  await js('document.querySelector(".onb-run a").click()');
  await until("The sign-in page did not open", () => opened.length === 1);
  assert.deepEqual(opened, ["https://auth.openai.com/authorize?state=sample"]);
  await pause();

  // Stopping and trying again.
  if (!filming) {
    await tabTo("Stop");
    await key("Space");
    await until("Sign-in did not stop", () => has(".onb-run", "Stopped."));
    await until("The keyboard did not return to Sign in", async () => await focused() === "Sign in");
    await key("Space");
    await until("Sign-in did not start again", () => has(".onb-run a", "Open sign-in page"));
  }
  // The person finishes in their browser.
  writeFileSync(mark, "");
  await until("The account did not become ready", async () => await focused() === "Chat with ChatGPT");
  await look("ready");
  await pause();

  // One more account of the same provider, with a name of its own.
  await tabTo("Add another ChatGPT account");
  await key("Space");
  await until("The second sign-in did not start", () => has(".account-progress", "Sign in to the account in your browser."));
  await look("second-signing-in");
  await pause();
  const token = `x.${Buffer.from(JSON.stringify({ email: "sam@studio.example" })).toString("base64url")}.x`;
  writeFileSync(second, JSON.stringify({ tokens: { id_token: token, account_id: "studio" } }));
  await until("The label was not offered", () => js('document.activeElement.matches(".account-label input")'));
  await look("second-label");
  await pause();
  await tabTo("Work");
  await key("Space");
  await until("The second account is not listed by its label", () => has(".onb-accounts .account-name", "Work"));
  await until("Setup does not ask how to switch", () => has(".onb-switching", "Switching accounts"));
  await look("second-account");
  await pause();
  await tabTo("Automatic");
  await key("Right");
  await until("Manual switching was not kept", () => has(".onb-switching", "the chat stops"));
  await look("manual-switching");
  await pause();

  if (!filming) {
    // Narrow, in the theme picked above, and in the other one.
    win.setSize(400, 700);
    await look("narrow");
    win.setSize(1080, 850);
    win.setSize(720, 550);
    await look("short");
    win.setSize(1080, 850);
    await tabTo("Extras");
    await key("Space");
    await step("Extras");
    await look("extras");
    await tabTo("Back");
    await key("Space");
    await step("Account");
    await tabTo("Back");
    await key("Space");
    await step("Welcome");
    assert.equal(await js('document.querySelector(".onb-sharing input").checked'), false);
    // Signed in now, so the first step leads straight to a chat.
    await look("welcome-ready");
    await js('document.querySelector(\'[data-theme="light"] ~ span input\').click()');
    await until("Appearance change was not saved", () => settings().theme === "light");
    await look("welcome-ready-light");
  }
  await tabTo("Chat with ChatGPT");
  await key("Space");
  await until("Setup did not close", () => js('!document.querySelector(".onb")'));
  await until("Setup completion was not saved", () => settings().onboarded === true);
  await until("The first chat is not ready for typing", () => js(
    'document.activeElement.matches(".composer textarea, .composer [contenteditable], textarea") && !document.activeElement.disabled'));
  await wait(400);
  await picture("chat");
  await pause();
  filming = false;
  await frames;
  assert.equal(settings().telemetryEnabled, false, "Finishing setup re-enabled telemetry");
  assert.equal(readFileSync("/work/profile/analytics-preference", "utf8"), "off");
  assert.deepEqual(failures, [], "Accessibility violations");
  console.log("First launch, account setup, keyboard navigation and persisted opt-out passed.");
}

import("./dist/main.js");
