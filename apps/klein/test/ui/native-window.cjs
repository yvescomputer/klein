// The app of native-window.sh: Klein as it is, with the made-up agent of restart.sh.
const { app, dialog } = require("electron");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const fail = (why) => {
  writeFileSync(join(process.env.KLEIN_TEST_STATE, "failed"), why);
  app.exit(1);
};
dialog.showErrorBox = (...words) => fail(`An error box: ${words.join(" ")}`);
dialog.showMessageBox = async (...args) => { fail(`A question: ${args.at(-1).message}`); return { response: 0 }; };

import("./fake.mjs").then(({ installFakeProvider, setModelSupport }) => {
  installFakeProvider();
  setModelSupport(true);
  return import("./dist/main.js");
}).catch((error) => fail(String(error.stack)));
