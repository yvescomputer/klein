// Runs the window's tests of the ported modules and keeps what those modules were asked and answered, for
// `tests/recorded.rs` to ask the Rust code the same.
//   node tools/record.mjs
import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KLEIN, MODEL } from "./bundle.mjs";

const MODULES = [
  ...globSync("renderer/**/*.ts", { cwd: join(KLEIN, "src") }),
  ...["items", "diff", "panel-files", "panel-launcher", "panel-shell", "composer-extras", "mobile", "pets", "side-chat", "visualizations", "update-status", "brand-icons", "sites", "remote-workspace", "ui/thread/meta"].map((name) => `renderer/${name}.tsx`),
  ...globSync("shared/*.ts", { cwd: join(KLEIN, "src") }),
];
/** Tests of pages that are quick, and ask the ported modules something. */
const PAGES = ["test/workflows.test.tsx", "test/remote-file-links.test.tsx"];
const SLOW = new Set(["test/mobile-sessions.test.ts", "test/recover-codex.test.ts"]);
/** The same function asked this often says enough. */
const MOST_CALLS = 60;
const MOST_TEXT = 120_000;

const folder = mkdtempSync(join(tmpdir(), "klein-recorded-"));
const calls = join(folder, "calls");
mkdirSync(calls);
try {
  const tests = globSync("test/*.test.ts", { cwd: KLEIN }).filter((file) => {
    const text = readFileSync(join(KLEIN, file), "utf8");
    // Tests of the background service start real processes, and ask these modules little. Whole pages (.tsx) take minutes.
    return /from "\.\.\/src\/renderer\//.test(text) ? !SLOW.has(file) : /from "\.\.\/src\/shared\//.test(text) && !/src\/main\//.test(text);
  });
  tests.push(...PAGES);
  const run = spawnSync(join(KLEIN, "node_modules/.bin/vitest"), ["run", "--config", join(MODEL, "tools/record.config.mjs"), ...tests], {
    cwd: KLEIN, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8",
    env: { ...process.env, KLEIN_RECORDED: calls, KLEIN_RECORDED_CACHE: join(folder, "cache"), KLEIN_RECORD_MODULES: MODULES.join(","), TZ: "UTC", LC_ALL: "en_US.UTF-8" },
  });
  console.log(run.stdout.split("\n").filter((line) => /FAIL|Test|Error/.test(line)).slice(-30).join("\n"));
  const counts = new Map();
  const sizes = new Map();
  const seen = new Set();
  const kept = [];
  for (const file of readdirSync(calls).sort()) {
    for (const line of readFileSync(join(calls, file), "utf8").split("\n")) {
      if (line === "") continue;
      // The time doesn't tell two calls apart.
      const key = line.replace(/"now":\d+,/, "");
      const name = JSON.parse(line).fn;
      const count = counts.get(name) ?? 0;
      const size = (sizes.get(name) ?? 0) + line.length;
      if (seen.has(key) || count >= MOST_CALLS || size > MOST_TEXT) continue;
      sizes.set(name, size);
      seen.add(key);
      counts.set(name, count + 1);
      kept.push(line);
    }
  }
  kept.sort();
  writeFileSync(join(process.argv[2] ?? join(MODEL, "tests/data"), "recorded.jsonl"), `${kept.join("\n")}\n`);
  for (const [name, count] of [...counts].sort()) console.log(`${String(count).padStart(5)} ${name}`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
