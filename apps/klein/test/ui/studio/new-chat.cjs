// Where a new chat runs: a folder is optional, and the computer shows once there are two.
// Real folders, a real Klein server on loopback; only the folder dialog is answered here.
//   DATA=empty SIZE=1100x720 test/ui/studio/run.sh test/ui/studio/new-chat.cjs <out-dir>
// TOUR_PART=film saves the frames of one walk through it, with a drawn pointer, instead.
const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const { dialog } = require("electron");
const film = require("/work/tour-part.json").part === "film";

module.exports = async ({ web, js, ready, click, key, type, shot, wait, box, checkAccessibility, failures }) => {
  const seen = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.checkVisibility({ visibilityProperty: true }))`;
  const until = async (code) => { for (let i = 0; i < 160; i++) { if (await js(code)) return; await wait(50); } throw new Error("Never came: " + code); };
  const tray = () => js(`[...document.querySelectorAll(".composer-tray-item")].filter((e) => e.checkVisibility()).map((e) => e.innerText.trim())`);
  const says = async (...labels) => { await until(`JSON.stringify([...document.querySelectorAll(".composer-tray-item")].filter((e) => e.checkVisibility()).map((e) => e.innerText.trim())) === ${JSON.stringify(JSON.stringify(labels))}`).catch(async () => assert.deepEqual(await tray(), labels)); };
  const field = ".composer-shell :is(textarea, .cm-content)";
  const row = (text) => js(`[...document.querySelectorAll(".tray-menu .mode-option")].find((e) => e.textContent.includes(${JSON.stringify(text)})).setAttribute("data-wanted", "")`).then(() => ".tray-menu [data-wanted]");
  const folder = ".composer-tray .tray-picker:first-child button", computer = ".composer-tray .tray-picker:last-child button";
  const home = "/home/test/code/";
  const open = async (name) => { mkdirSync(home + name, { recursive: true }); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [home + name] }); };

  if (film) {
    for (const name of ["recipe-box", "garden-planner"]) { await open(name); await js("klein.addProject()"); await wait(20); }
    await again();
    if ((await tray())[0] !== "Add folder") await click(".composer-tray-remove");
    return record();
  }

  // Nothing yet: no computer, and a folder only if wanted.
  await says("Add folder");
  assert.equal(await js(`${seen(field)}.placeholder`), "Ask anything. @ to mention, / for commands");
  await shot("1-new-chat");
  await click(folder);
  assert.equal(await js("document.activeElement.textContent"), "Open folder…", "The keyboard starts on the one thing to do");
  await shot("2-no-folders");
  await open("recipe-box");
  await key("Enter");
  await says("recipe-box");
  await shot("3-folder");
  await checkAccessibility("folder", ".composer-tray");

  // What is typed stays while folders come and go.
  await js(`${seen(field)}.focus()`);
  await type("Plan a week of dinners");
  await click(".composer-tray-remove");
  await says("Add folder");
  await until(`document.activeElement === ${seen(field)}`);
  assert.equal(await js(`${seen(field)}.value`), "Plan a week of dinners");
  for (const name of ["garden-planner", "a-folder-with-quite-a-long-name-for-its-tray"]) {
    await open(name);
    await click(folder);
    await click(await row("Open folder…"));
    await says(name);
  }

  // A second computer: both are named, and the other one stands out.
  await server();
  const before = failures;
  await again();
  await says("a-folder-with-quite-a-long-name-for-its-tray", "This computer");
  await click(folder);
  assert.ok(!(await js(`document.querySelector(".tray-menu").textContent.includes("another computer")`)), "The computer has its own list now");
  await shot("4-recent-folders");
  await key("Escape");
  await click(computer);
  await shot("5-computers");
  await checkAccessibility("computers", ".tray-menu");
  await click(await row("Studio Mac"));
  await says("bakery-site", "Studio Mac");
  assert.equal(await js(`${seen(".composer-tray-remove")} === undefined`), true, "A chat there needs its folder");
  await shot("6-remote");
  await checkAccessibility("remote", ".composer-tray");
  await click(computer);
  await click(await row("This computer"));
  await says("a-folder-with-quite-a-long-name-for-its-tray", "This computer");

  // Narrow, everything still fits.
  require("electron").BrowserWindow.getAllWindows()[0].setSize(480, 720);
  await wait(500);
  assert.ok(await js(`(() => { const t = ${seen(".composer-tray")}, r = t.getBoundingClientRect(); return t.scrollWidth <= t.clientWidth + 1 && [...t.querySelectorAll("button")].every((b) => { const q = b.getBoundingClientRect(); return q.left >= r.left && q.right <= r.right && q.height >= 24 && q.width >= 24; }); })()`), "The tray fits a narrow window");
  await shot("7-narrow");
  assert.deepEqual([...before, ...failures], []);
  console.log("new chat: folders and computers");

  /** A second computer, with a folder of its own. */
  async function server() {
    const { startServer } = await import("@klein-kit/server");
    const { port, token } = await startServer({ port: 0, machine: { allowCompute: () => true, directory: "/work/host", specialties: () => [] } });
    const { id } = await js(`klein.addServer(${JSON.stringify({ label: "Studio Mac", url: `ws://127.0.0.1:${port}`, token })})`);
    mkdirSync("/home/test/sites/bakery-site", { recursive: true });
    await until(`klein.bootstrap().then((data) => data.connections.some((c) => c.id === ${JSON.stringify(id)} && c.status === "connected"))`);
    await js(`klein.addRemoteProject(${JSON.stringify(id)}, "/home/test/sites/bakery-site")`);
  }
  /** Projects and servers added behind the window's back show after a reload, which takes axe along. */
  async function again() {
    await wait(400);
    web.reload();
    await wait(600);
    await ready(".composer-tray", 15000);
    await wait(500);
    ({ checkAccessibility, failures } = await require("/work/axe.cjs")(js));
  }

  async function record() {
    mkdirSync("/shots/frames", { recursive: true });
    const times = [];
    let began = 0;
    // One take after the other: the reload between them is left out.
    const take = async (steps) => {
      await js(`(() => { const e = document.createElement("div"); e.id = "film-pointer"; e.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;left:0;top:0;transition:transform .38s cubic-bezier(.3,0,.2,1);transform:translate(620px,540px)"; e.innerHTML = '<svg width="22" height="26"><path d="M2 2v18l4.6-4.3 3 7 3.2-1.4-3-6.8H16z" fill="#fff" stroke="#000" stroke-width="1.4"/></svg>'; document.body.append(e); })()`);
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
    const pick = async (text, rest) => press(await row(text), rest);
    const say = async (text, pause) => { for (const letter of text) { await web.insertText(letter); await wait(pause); } };
    await take(async () => {
      await wait(900);
      await js(`${seen(field)}.focus()`);
      await say("Suggest a few names for the app", 24);
      await wait(600);
      await press(folder, 1000);
      await pick("recipe-box", 1200);
      await press(".composer-tray-remove", 900);
      await press(folder, 500);
      await say("gard", 110);
      await wait(400);
      await key("Enter");
      await wait(1200);
    });
    await server();
    await again();
    await take(async () => {
      await wait(1000);
      await press(computer, 1000);
      await pick("Studio Mac", 1800);
    });
    writeFileSync("/shots/frames/times.json", JSON.stringify(times));
    console.log("frames", times.length, "over", began, "ms");
  }
};
