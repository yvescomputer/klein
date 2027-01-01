// The app of window-picture.sh: Klein as it is, with the made-up agent of restart.sh. Once what is on the screen stays
// the same, it is kept, and Klein quits as from its menu.
const { app, desktopCapturer, dialog } = require("electron");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const state = (name) => join(process.env.KLEIN_TEST_STATE, name);
const fail = (why) => {
  writeFileSync(state("failed"), why);
  app.exit(1);
};
dialog.showErrorBox = (...words) => fail(`An error box: ${words.join(" ")}`);
dialog.showMessageBox = async (...args) => { fail(`A question: ${args.at(-1).message}`); return { response: 0 }; };

/** How many colours of a picture's pixels differ: a bare screen has one or two. */
function colours(bitmap) {
  const seen = new Set();
  for (let at = 0; at < bitmap.length && seen.size < 40; at += 4 * 7) seen.add(bitmap.readUInt32LE(at));
  return seen.size;
}

async function look() {
  let last;
  let still = 0;
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const [screen] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1440, height: 900 } });
    const now = screen?.thumbnail.toBitmap();
    if (now === undefined || now.length === 0) continue;
    still = last !== undefined && now.equals(last) && colours(now) >= 40 ? still + 1 : 0;
    last = now;
    if (still < 4) continue;
    writeFileSync(state("screen.png"), screen.thumbnail.toPNG());
    app.quit();
    return;
  }
  fail("The window never came to rest with something in it");
}

import("./fake.mjs").then(({ installFakeProvider, setModelSupport }) => {
  installFakeProvider();
  setModelSupport(true);
  return import("./dist/main.js");
  // The background service starts from this file too. It must not quit under the window.
}).then(() => app.whenReady()).then(() => app.commandLine.hasSwitch("klein-session-host") ? undefined : look()).catch((error) => fail(String(error.stack)));
