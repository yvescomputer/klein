// Run the actual gallery offline, including the bundled Outremer faces.
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

// Flex alignment alone cannot catch a label whose ink sits a pixel too high.
// Read the capital letters, excluding the leading icon, border and bevel.
function checkLabel(image, { left, top, width, height }) {
  const pixels = image.crop({ x: left, y: top, width, height }).toBitmap();
  const rows = [];
  for (let y = 3; y < height - 3; y++) {
    for (let x = 0; x < width; x++) {
      // White text on Klein blue, in Electron's BGRA bitmap.
      if (pixels[(y * width + x) * 4 + 2] > 150) {
        rows.push(y);
        break;
      }
    }
  }
  assert.ok(rows.length > 4, "Missing button label");
  const topGap = rows[0], bottomGap = height - 1 - rows.at(-1);
  assert.ok(Math.abs(topGap - bottomGap) <= 1, `${height}px button has ${topGap}px above and ${bottomGap}px below its label`);
}

async function run() {
  const win = new BrowserWindow({ width: 1100, height: 840, useContentSize: true });
  const web = win.webContents;
  const js = (script) => web.executeJavaScript(script);
  await win.loadFile("out/ui-gallery/index.html");
  await js("document.fonts.ready.then(() => true)");
  const { checkAccessibility, failures } = await require("./axe.cjs")(js);
  const themes = await js('Array.from(document.querySelectorAll(".theme-card"), el => el.dataset.themeId)');
  assert.ok(themes.includes("klein"));
  const seen = new Set();
  for (const mode of ["light", "dark"]) {
    await js(`document.querySelectorAll('header [role="radio"]')[${mode === "light" ? 0 : 1}].click()`);
    for (const id of themes) {
      await js(`document.querySelector('[data-theme-id="${id}"]').click()`);
      const effective = await js("document.documentElement.dataset.previewMode");
      const name = id + "-" + effective;
      if (seen.has(name)) continue;
      seen.add(name);
      await wait(200);
      const { send, buttons } = await js(`(() => {
        const send = getComputedStyle(document.querySelector(".send-button:enabled")).backgroundColor;
        const buttons = Array.from(document.querySelectorAll(".action-sizes .btn:enabled"), (button) => {
          const range = document.createRange();
          range.selectNodeContents(button.lastChild);
          const text = range.getBoundingClientRect();
          const rect = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return { left: Math.ceil(text.left), width: Math.floor(text.width), top: Math.round(rect.top),
            height: rect.height, fill: style.backgroundColor, label: style.color };
        });
        return { send, buttons };
      })()`);
      assert.deepEqual(buttons.map(b => b.height), [24, 26, 32, 40]);
      assert.ok(buttons.every(b => b.fill === send && b.label === "rgb(255, 255, 255)"), name);
      if (id === "klein") {
        assert.equal(send, mode === "light" ? "rgb(27, 78, 216)" : "rgb(52, 107, 241)");
        const image = await web.capturePage();
        writeFileSync("/work/shots/" + name + ".png", image.toPNG());
        for (const button of buttons) checkLabel(image, button);
      }
      await checkAccessibility(name, "main");
    }
  }
  win.setSize(375, 760);
  await js('document.querySelector(".preferences summary").click()');
  await wait(200);
  assert.ok(await js("document.body.scrollWidth <= innerWidth"));
  await checkAccessibility("narrow", "main");
  assert.deepEqual(failures, []);
  console.log("Button size, label alignment and accessibility passed across", seen.size, "theme variants.");
}

app.whenReady().then(run).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
