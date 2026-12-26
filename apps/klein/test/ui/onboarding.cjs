// Offline, synthetic first launch. The renderer and settings IPC are real.
const assert = require("node:assert/strict");
const { readFileSync, writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { app, ipcMain } = require("electron");
const saved = require("./saved.cjs");

app.once("browser-window-created", (_, win) => {
  ipcMain.removeHandler("providers:detect");
  ipcMain.handle("providers:detect", () => ({
    ok: true,
    value: [
      { provider: "claude", installed: false },
      { provider: "codex", installed: true, authenticated: false },
    ],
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
  const js = script => web.executeJavaScript(script);
  const { checkAccessibility, failures } = await require("./axe.cjs")(js);
  async function until(description, check) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await wait(75);
    }
    throw new Error(description);
  }
  async function key(keyCode, modifiers = []) {
    for (const type of ["keyDown", "keyUp"]) web.sendInputEvent({ type, keyCode, modifiers });
    await wait(100);
  }
  async function step(name) {
    await until("Focus did not reach " + name, () => js(
      `document.activeElement.matches(".onb-stage") && document.querySelector('.onb [aria-current="step"]').textContent === ${JSON.stringify(name)}`,
    ));
    await wait(420);
    assert.ok(await js(`Array.from(document.querySelectorAll(".onb-stage, .onb-foot, .onb-top"))
      .every(el => el.clientWidth >= el.scrollWidth - 1)`), name + " overflowed horizontally");
    await checkAccessibility(name, ".onb");
    const image = await web.capturePage();
    writeFileSync(`/work/shots/onboarding-${name}.png`, image.toPNG());
  }
  const settings = () => saved().settings;
  win.setSize(1080, 850);
  await until("The opening did not take focus", () => js('document.activeElement.matches(".onb-opening")'));
  await wait(1200);
  await checkAccessibility("Opening", ".onb");
  writeFileSync("/work/shots/onboarding-Opening.png", (await web.capturePage()).toPNG());
  await key("Enter");
  await wait(900);
  await step("Welcome");
  await key("Tab");
  assert.ok(await js('document.activeElement.matches(".onb-sharing input:checked")'), "Expected the opt-out first");
  await key("Space");
  await until("Telemetry choice was not saved", () => settings().telemetryEnabled === false);

  win.setSize(720, 550);
  await key("Tab");
  assert.ok(await js('document.activeElement.matches(".onb-card input:checked")'), "Expected the current appearance");
  await key("Right");
  await until("Appearance change was not saved", () => settings().theme === "dark");
  assert.equal(await js('document.querySelector(".onb-sharing input").checked'), false);
  await key("Tab");
  assert.ok(await js('document.activeElement.matches(".onb-foot button")'), "Expected Get started");
  await key("Space");
  await step("Agents");
  assert.equal(await js('document.querySelector(".onb-command-text").textContent'), "codex login");
  await key("Enter");
  await step("Workspace");
  await key("Enter");
  await until("Setup did not close", () => js('!document.querySelector(".onb")'));
  await until("Setup completion was not saved", () => settings().onboarded === true);
  assert.equal(settings().telemetryEnabled, false, "Finishing setup re-enabled telemetry");
  assert.equal(readFileSync("/work/profile/analytics-preference", "utf8"), "off");
  assert.deepEqual(failures, [], "Accessibility violations");
  console.log("First launch, keyboard navigation and persisted opt-out passed.");
}

import("./dist/main.js");
