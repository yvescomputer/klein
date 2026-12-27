// What an agent may do, named in the composer, chosen in its menu and in Settings.
// Agents are answered here; the second computer is a real Klein server on loopback that only allows more access.
//   DATA=empty SIZE=1100x720 test/ui/studio/run.sh test/ui/studio/permissions.cjs <out-dir>
// TOUR_PART=film saves the frames of one walk through it, with a drawn pointer, instead.
const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const film = require("/work/tour-part.json").part === "film";

module.exports = async ({ win, web, js, ready, click, key, type, shot, menu, wait, box, checkAccessibility, failures }) => {
  const seen = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.checkVisibility({ visibilityProperty: true }))`;
  const until = async (code) => { for (let i = 0; i < 160; i++) { if (await js(code)) return; await wait(50); } throw new Error("Never came: " + code); };
  /** Marks the one with that text, so the pointer can find it. */
  const mark = async (sel, text) => {
    await until(`[...document.querySelectorAll(${JSON.stringify(sel)})].some((e) => e.checkVisibility() && e.textContent.includes(${JSON.stringify(text)}))`);
    await js(`(() => { document.querySelectorAll("[data-wanted]").forEach((e) => e.removeAttribute("data-wanted")); [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.checkVisibility() && e.textContent.includes(${JSON.stringify(text)})).setAttribute("data-wanted", ""); })()`);
    return "[data-wanted]";
  };
  const trigger = ".permission-trigger", field = ".composer-shell :is(textarea, .cm-content)";
  const computer = (name) => mark(".composer-tray-item", name);
  const label = () => js(`${seen(trigger)}.innerText.trim()`);
  const says = async (text) => { await until(`${seen(trigger)}?.innerText.trim() === ${JSON.stringify(text)}`).catch(async () => assert.equal(await label(), text)); };
  const rows = () => js(`[...document.querySelectorAll(".choices .choice")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`);
  const four = ["Just looking No edits", "Ask first Asks before changes", "Auto Edits, asks if risky", "Full access Never asks"];
  // The model and its reasoning keep their place whatever the permission says.
  const model = () => js(`JSON.stringify([".model-trigger", ".level-trigger"].map((s) => { const r = [...document.querySelectorAll(s)].find((e) => e.checkVisibility())?.getBoundingClientRect(); return r && [r.x, r.width]; }))`);
  const openSettings = async () => {
    await menu("settings");
    await ready("[role=dialog]");
    return mark("[role=dialog] button", "New chats");
  };
  const permissionSelect = async () => {
    await until(`[...document.querySelectorAll("[role=dialog] *")].some((e) => e.children.length === 0 && e.textContent === "Permission for new chats")`);
    await js(`(() => { document.querySelectorAll("[data-wanted]").forEach((e) => e.removeAttribute("data-wanted")); let e = [...document.querySelectorAll("[role=dialog] *")].find((e) => e.children.length === 0 && e.textContent === "Permission for new chats"); while (!e.querySelector(".select")) e = e.parentElement; e.querySelector(".select").setAttribute("data-wanted", ""); })()`);
    return "[data-wanted]";
  };

  // The agents answer a moment after the window opens.
  await ready(".level-trigger");
  if (film) return record();

  await says("Auto");
  await shot("1-new-chat");
  const place = await model();
  await click(trigger);
  assert.deepEqual(await rows(), four);
  await shot("2-menu");
  await checkAccessibility("permissions", ".choices");
  await key("Escape");

  // The default for new chats, in the same words. One without a pick of its own follows it.
  await click(await openSettings());
  await click(await permissionSelect());
  await shot("3-settings-list");
  await click(await mark(".select-menu .picker-row", "Ask first"));
  await until(`[...document.querySelectorAll("[role=dialog] .select-value")].some((e) => e.textContent === "Ask first")`);
  await shot("4-settings");
  await checkAccessibility("settings", "[role=dialog]");
  await key("Escape");
  await says("Ask first");
  assert.equal(await model(), place);
  await shot("5-ask-first");

  await click(trigger);
  await click(await mark(".choices .choice", "Full access"));
  await says("Full access");
  assert.equal(await model(), place);
  await shot("6-full-access");
  // The keyboard alone gets to the first one.
  await click(trigger);
  for (let i = 0; i < 3; i++) await key("Up");
  await key("Enter");
  await says("Just looking");
  assert.equal(await model(), place);
  await shot("7-just-looking");
  await checkAccessibility("named permission", ".composer-shell");

  // Another computer that only allows more than that: nothing is raised, the user picks.
  await server();
  const before = failures;
  await again();
  // The window came back with what was picked, not with the default, which allows more.
  await says("Just looking");
  await click(await computer("This computer"));
  await click(await mark(".tray-menu .mode-option", "Studio Mac"));
  await says("Choose access");
  await shot("8-choose");
  await click(trigger);
  assert.deepEqual(await rows(), four.slice(2));
  assert.equal(await js(`document.querySelectorAll('.choices .choice[aria-selected="true"] .choice-check').length`), 0, "Nothing is picked yet");
  await shot("9-choose-menu");
  await checkAccessibility("choose access", ".choices");
  await click(await mark(".choices .choice", "Auto"));
  await says("Auto");
  await click(await computer("Studio Mac"));
  await click(await mark(".tray-menu .mode-option", "This computer"));

  // Narrow: the icon alone, and it still says its name.
  win.setSize(480, 720);
  await wait(500);
  await until(`${seen(trigger)}.innerText.trim() === "" && ${seen(trigger)}.ariaLabel.startsWith("Permissions: ")`);
  await click(trigger);
  assert.equal((await rows()).length, 4);
  await shot("10-narrow");
  assert.deepEqual([...before, ...failures], []);
  console.log("permissions: named, chosen, kept");

  /** A second computer that doesn't let anyone ask for less than Auto. */
  async function server() {
    const { startServer } = await import("@klein-kit/server");
    const { port, token } = await startServer({ port: 0, permissionModes: ["accept-edits", "full-auto"], machine: { allowCompute: () => true, directory: "/work/host", specialties: () => [] } });
    const { id } = await js(`klein.addServer(${JSON.stringify({ label: "Studio Mac", url: `ws://127.0.0.1:${port}`, token })})`);
    mkdirSync("/home/test/sites/bakery-site", { recursive: true });
    await until(`klein.bootstrap().then((data) => data.connections.some((c) => c.id === ${JSON.stringify(id)} && c.status === "connected"))`);
    await js(`klein.addRemoteProject(${JSON.stringify(id)}, "/home/test/sites/bakery-site")`);
  }
  /** Servers added behind the window's back show after a reload, which takes axe along. */
  async function again() {
    await wait(400);
    web.reload();
    await wait(600);
    await ready(".level-trigger", 15000);
    await wait(500);
    ({ checkAccessibility, failures } = await require("/work/axe.cjs")(js));
  }

  async function record() {
    mkdirSync("/shots/frames", { recursive: true });
    const times = [];
    let began = 0;
    // One take after the other: the reload between them is left out.
    const take = async (steps) => {
      await js(`(() => { const e = document.createElement("div"); e.id = "film-pointer"; e.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;left:0;top:0;transition:transform .38s cubic-bezier(.3,0,.2,1);transform:translate(620px,560px)"; e.innerHTML = '<svg width="22" height="26"><path d="M2 2v18l4.6-4.3 3 7 3.2-1.4-3-6.8H16z" fill="#fff" stroke="#000" stroke-width="1.4"/></svg>'; document.documentElement.append(e); })()`);
      const start = Date.now();
      let going = true;
      const loop = (async () => {
        while (going) {
          const at = Date.now() - start;
          writeFileSync(`/shots/frames/${String(times.length).padStart(4, "0")}.jpg`, (await web.capturePage()).toJPEG(94));
          times.push(began + at);
          await wait(Math.max(0, 66 - (Date.now() - start - at)));
        }
      })();
      await steps();
      going = false;
      await loop;
      began += Date.now() - start;
    };
    const press = async (sel, rest = 900) => {
      const p = await box(sel);
      await js(`document.getElementById("film-pointer").style.transform = "translate(${p.x - 2}px,${p.y - 2}px)"`);
      await wait(480);
      await click(sel);
      await wait(rest);
    };
    const pick = async (sel, text, rest) => press(await mark(sel, text), rest);
    await take(async () => {
      await wait(900);
      await js(`${seen(field)}.focus()`);
      for (const letter of "Tidy up the recipe page") { await type(letter); await wait(10); }
      await press(await openSettings(), 700);
      await press(await permissionSelect(), 1000);
      await pick(".select-menu .picker-row", "Ask first", 1300);
      await key("Escape");
      await wait(1300);
      await press(trigger, 1200);
      await pick(".choices .choice", "Full access", 1100);
      await press(trigger, 800);
      await pick(".choices .choice", "Just looking", 1400);
    });
    await server();
    await again();
    await take(async () => {
      await wait(900);
      await press(await computer("This computer"), 700);
      await pick(".tray-menu .mode-option", "Studio Mac", 1400);
      await press(trigger, 1300);
      await pick(".choices .choice", "Auto", 1500);
    });
    writeFileSync("/shots/frames/times.json", JSON.stringify(times));
    console.log("frames", times.length, "over", began, "ms");
  }
};
