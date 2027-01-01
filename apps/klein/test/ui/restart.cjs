// Loaded only by the disposable test package in restart.sh.
const { app, dialog } = require("electron");
const { existsSync, writeFileSync, readFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const assert = require("node:assert/strict");
const host = app.commandLine.hasSwitch("klein-session-host");
const handoff = existsSync("/work/handoff.cjs") ? require("./handoff.cjs") : undefined;
const result = "/work/result";
function pass() {
  app.once("will-quit", () => writeFileSync(result, "ok"));
  app.quit();
}
function fail(error) {
  console.error(error);
  writeFileSync(result, "failed " + error.stack);
  app.exit(1);
}
dialog.showErrorBox = (...args) => fail(new Error(args.join(" ")));

async function test(win) {
  const web = win.webContents;
  const js = (code) => web.executeJavaScript(code);
  async function visible(text) {
    for (let i = 0; i < 100; i++) {
      if (await js(`(document.body.innerText + document.querySelector(".pearl textarea")?.value).includes(${JSON.stringify(text)})`)) return;
      await wait(100);
    }
    throw new Error("Missing " + text + " in " + await js("document.body.innerText.slice(0,600)"));
  }
  if (existsSync("/work/projectless.cjs")) {
    await require("./projectless.cjs").run({ web, js, visible, pass });
    return;
  }
  if (existsSync("/work/attention.cjs")) {
    await require("./attention.cjs").run({ web, js, visible, pass });
    return;
  }
  if (existsSync("/work/history.cjs")) {
    await require("./history.cjs").run({ web, js, visible, pass });
    return;
  }
  if (existsSync("/work/accounts.cjs")) {
    await require("./accounts.cjs").run({ web, js, visible, pass });
    return;
  }
  if (existsSync("/work/idle.cjs")) {
    await require("./idle.cjs").run({ web, js, visible, pass });
    return;
  }
  if (existsSync("/work/remove.cjs")) {
    await require("./remove.cjs").run({ web, js, visible, pass });
    return;
  }
  if (existsSync("/work/work.cjs")) {
    await require("./work.cjs").run({ web, js, visible, pass });
    return;
  }
  const start = 'klein.startSession({chatId:"40af1cb3-5a0c-4d9a-84fb-465d65f21181",projectId:"test",connectionId:"local",provider:"pi"})';
  await visible("Welcome back");
  const session = await js(start);
  if (existsSync("/work/retry.cjs")) {
    await require("./retry.cjs").run({ web, js, visible, session, start });
    return pass();
  }
  if (handoff) {
    await handoff.run({ web, js, visible, session, start });
    return pass();
  }
  const id = JSON.stringify(session.sessionId);
  if (!existsSync("/work/session")) {
    writeFileSync("/work/session", id);
    await js(`klein.prompt(${id},{text:"ask: keep-running",attachments:[]})`);
    await visible("keep-running");
    await js(`klein.prompt(${id},{text:"slow:400",attachments:[]})`);
    await wait(200);
    await js('document.querySelector(".pearl textarea").focus()');
    await web.insertText("Unsent draft");
    await visible("Unsent draft");
    await js("void klein.reload()");
    return;
  }
  if (existsSync("/work/settled")) {
    assert.notEqual(id, readFileSync("/work/session", "utf8"));
    await visible("slept");
    return pass();
  }
  assert.equal(id, readFileSync("/work/session", "utf8"));
  await visible("keep-running");
  if (!existsSync("/work/crashed")) await visible("Unsent draft");
  if (!existsSync("/work/restarted")) {
    console.log("Renderer reloaded, same live agent");
    writeFileSync("/work/restarted", String(process.pid));
    // Simulate upgrading a build with the same package version while busy.
    const bundle = readFileSync("dist/main.js", "utf8");
    const build = bundle.match(/build: "([0-9a-f-]{36})"/)[1];
    writeFileSync("dist/main.js", bundle.replaceAll(build, "next-build"));
    await js("void klein.restart()");
    return;
  }
  assert.notEqual(String(process.pid), readFileSync("/work/restarted", "utf8"));
  if (!existsSync("/work/answered")) assert.equal(session.running, true);
  if (!existsSync("/work/crashed")) {
    // Keep the approval open past the first service upgrade check.
    await wait(5500);
    writeFileSync("/work/crashed", "1");
    web.forcefullyCrashRenderer();
    return;
  }
  if (!existsSync("/work/answered")) {
    assert.equal(session.pendingApprovals[0].request.id, "perm-1");
    assert.equal(session.queued.length, 1);
    writeFileSync("/work/answered", "1");
    // The queued turn completes while the new page is still loading.
    web.session.webRequest.onBeforeRequest({ urls: ["file://*/*index.html"] }, (_, done) => {
      setTimeout(() => done({}), 800);
    });
    await js(`klein.respondPermission(${id},"perm-1",{behavior:"allow"})`);
    await js("void klein.reload()");
    return;
  }
  assert.equal(session.running, false);
  await visible("permission allow");
  await visible("slept");
  const { transcript } = await js('klein.chatHistory("40af1cb3-5a0c-4d9a-84fb-465d65f21181")');
  assert.equal(transcript.filter(message => message.text === "slept").length, 1);
  console.log("New desktop attached, approval answered, queued turn finished once");
  writeFileSync("/work/settled", "1");
}

if (!host) app.on("browser-window-created", (_, win) => {
  win.webContents.on("did-finish-load", () => test(win).catch(fail));
  win.webContents.on("console-message", (details) => {
    if (details.level === "error") console.error(details.message);
  });
});
import("./fake.mjs").then(async ({ installFakeProvider, setModelSupport }) => {
  installFakeProvider();
  setModelSupport(true);
  await handoff?.install();
  // Keep the previous service through the window reload. The full restart loads the new owner.
  if (host && existsSync("/work/dist/old-host.js") && !existsSync("/work/reloaded")) return import("./dist/old-host.js");
  return import("./dist/main.js");
}).catch(fail);
