// Writes the data this crate takes from the TypeScript: the settings of a new install, and the demo workspace.
//   node tools/generate.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KLEIN, MODEL, load } from "./bundle.mjs";

/** Times in the demo are relative to this moment; `demo.rs` moves them to now. */
const BASE = 1_700_000_000_000;
Date.now = () => BASE;

// loadFixture isn't exported, and importing app.tsx needs a browser, so it is taken out by its text.
const app = readFileSync(join(KLEIN, "src/renderer/app.tsx"), "utf8");
const from = app.indexOf("function loadFixture(");
const fixture = app.slice(from, app.indexOf("\n}\n", from) + 3);
if (from < 0) throw new Error("app.tsx has no loadFixture any more");

globalThis.document = { body: { dataset: {} } };
globalThis.window = { location: { search: "" } };
const { loadFixture, workflowFixture, fixtureGitStatus, DEFAULT_SETTINGS } = await load(`
  import { LOCAL_CONNECTION_ID, DEFAULT_SETTINGS } from "../shared/ipc.js";
  import { workflowFixture } from "./fixture-workflows.js";
  import { fixtureFailedItems, fixtureGitStatus, fixtureItems, fixtureQuestionItems } from "./fixture.js";
  ${fixture}
  export { loadFixture, workflowFixture, fixtureGitStatus, DEFAULT_SETTINGS };
`);

const demo = { base: BASE };
const set = (key) => (value) => { demo[key] = value; };
loadFixture(set("projects"), set("chats"), set("connections"), set("tabs"), set("activeTabId"), set("homeDir"));
demo.gitStatus = fixtureGitStatus();
// What the first chat is instead with `DEMO_WORKFLOW`.
demo.workflows = Object.fromEntries(["claude", "codex", "antigravity"].map((name) => [name, workflowFixture(name)]));

// The ids nextId gives have something random in them, which would change the file each time.
const text = JSON.stringify(demo, null, 1).replace(/item-[a-z0-9]+-(\d+)/g, "item-demo-$1");
writeFileSync(join(MODEL, "src/data/demo.json"), `${text}\n`);
writeFileSync(join(MODEL, "src/data/default-settings.json"), `${JSON.stringify(DEFAULT_SETTINGS, null, 1)}\n`);
