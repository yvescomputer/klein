import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import { reservedTags, skipReason, stableVersion } from "./daily-release.mjs";
import nightlyBuild from "../apps/klein/build/nightly.cjs";
import { nightlyVersion, release, stage } from "./release.mjs";

test("nightly packages keep the stable app ID and use their own name and icon", async () => {
  const app = join(import.meta.dirname, "../apps/klein");
  const { build } = JSON.parse(await readFile(join(app, "package.json"), "utf8"));
  assert.equal(build.productName, "Klein");
  assert.equal(nightlyBuild.appId, build.appId);
  assert.equal(nightlyBuild.productName, process.platform === "linux" ? "Klein" : "Klein (Nightly)");
  assert.equal(nightlyBuild.linux.desktop.entry.Name, "Klein (Nightly)");
  assert.equal(nightlyBuild.linux.icon, nightlyBuild.icon);
  assert.equal(nightlyBuild.linux.extraResources.find(({ to }) => to === "icon.png").from, nightlyBuild.icon);
  assert.ok(!nightlyBuild.mac.extraResources.some(({ to }) => to === "Assets.car"));
  assert.ok(!nightlyBuild.mac.extendInfo.CFBundleIconName);
  assert.ok((await readFile(join(app, nightlyBuild.icon))).length > 0);
});

test("Mac signing skips Chromium's language files and nothing else", () => {
  const ignored = new RegExp(nightlyBuild.mac.signIgnore);
  const framework = "Klein.app/Contents/Frameworks/Electron Framework.framework";
  assert.ok(ignored.test(framework + "/Versions/A/Resources/de.lproj/locale.pak"));
  for (const file of [framework, framework + "/Versions/A/Electron Framework", "Klein.app", "pty.node", "spawn-helper"]) {
    assert.ok(!ignored.test(file), file);
  }
});

test("releases package beside CI but publish only after both pass", async () => {
  const { jobs } = parse(await readFile(join(import.meta.dirname, "../.github/workflows/release.yml"), "utf8"));
  assert.equal(jobs.package.needs, "validate");
  assert.match(jobs.package.if, /needs\.validate\.outputs\.tag != ''/);
  assert.deepEqual(jobs.release.needs, ["validate", "ci", "package"]);
  assert.doesNotMatch(jobs.release.if, /always|failure|cancelled/);
});

test("nightly versions use the desktop base and a numeric run number", () => {
  assert.equal(nightlyVersion("0.1.0", "123"), "0.1.0-next.123");
  assert.equal(nightlyVersion("1.0.0-next.1", "4"), "1.0.0-next.4");
  for (const number of ["", "0", "01", "-1", "1.2", "1\n"]) {
    assert.throws(() => nightlyVersion("0.1.0", number));
  }
  assert.throws(() => nightlyVersion("1.0.0-beta.1", "1"));
});

test("release planning pins the source branch and rejects mismatched or reused tags", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "klein-source-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd });
  const run = (number, ...args) => execFileSync(process.execPath, [join(import.meta.dirname, "release.mjs"), ...args], {
    cwd, encoding: "utf8", stdio: "pipe", env: { ...process.env, KLEIN_NIGHTLY_NUMBER: number },
  }).trim();
  await mkdir(join(cwd, "apps/klein"), { recursive: true });
  await writeFile(join(cwd, "apps/klein/package.json"), JSON.stringify({ version: "0.1.0" }));
  git("init", "-q", "-b", "main");
  git("add", ".");
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "--allow-empty", "-qm", "test");
  commit();
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const checkDaily = (branch, tag) => execFileSync(process.execPath,
    [join(import.meta.dirname, "release.mjs"), "check", tag], {
      cwd, encoding: "utf8", stdio: "pipe", env: { ...process.env, KLEIN_DAILY_BRANCH: branch },
    }).trim();
  assert.equal(checkDaily("main", "v0.1.1"), "latest");
  assert.throws(() => checkDaily("main", "v0.1.0-next.123"), /Wrong daily branch/);
  git("tag", "v0.1.0");
  assert.throws(() => checkDaily("main", "v0.1.0"), /reused/);
  assert.equal(run("", "plan", "v0.1.0"), "v0.1.0");
  assert.equal(run("", "check", "v0.1.0"), "latest");
  assert.throws(() => run("", "plan", "v0.2.0"), /matching/);

  commit();
  git("update-ref", "refs/remotes/origin/nightly", "HEAD");
  assert.throws(() => run("", "plan", "v0.1.0"), /Check out/);
  const tag = run("123", "plan", "main");
  assert.equal(tag, "v0.1.0-next.123");
  assert.equal(checkDaily("nightly", tag), "next");
  assert.throws(() => checkDaily("main", "v0.1.1"), /merge-base/);
  assert.equal(run("123", "check", tag), "next");
  assert.throws(() => run("124", "check", tag), /matching/);
  git("tag", tag);
  assert.throws(() => run("123", "check", tag), /new nightly/);
  commit();
  assert.throws(() => run("124", "plan", "main"), /merge-base/);
  git("update-ref", "refs/remotes/origin/nightly", "HEAD");
  await writeFile(join(cwd, "untracked"), "change");
  assert.throws(() => run("124", "plan", "main"), /clean/);
});

test("stable and next tags select distinct branches and feeds", () => {
  assert.deepEqual(release("v1.2.3", "1.2.3"), { branch: "main", channel: "latest", version: "1.2.3" });
  assert.deepEqual(release("v1.0.0-next.2", "1.0.0-next.2"), { branch: "nightly", channel: "next", version: "1.0.0-next.2" });
  for (const name of ["1.2.3", "v1.2", "v01.2.3", "v1.2.3-next", "v1.2.3-next.01", "v1.2.3-rc.2", "v1.2.3\n"]) {
    assert.throws(() => release(name, name.slice(1)));
  }
  assert.throws(() => release("v1.2.3", "1.2.4"));
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "klein-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const destination = join(dir, "staged");
  const version = "1.0.0-next.2";
  const spec = release("v" + version, version);
  const files = [];
  for (const name of ["x64.pacman", "x86_64.AppImage"]) {
    const url = "Klein-" + version + "-linux-" + name;
    const sha512 = createHash("sha512").update(name).digest("base64");
    await writeFile(join(dir, url), name);
    files.push({ url, size: name.length, sha512 });
  }
  const writeFeed = () => writeFile(join(dir, "next-linux.yml"), stringify({ version, files }));
  await writeFeed();
  return { dir, destination, spec, files, writeFeed, run: () => stage(spec, "linux", dir, destination) };
}

test("only verified assets, matching feed and checksums go to staging", async (t) => {
  const { dir, destination, files, run } = await fixture(t);
  await writeFile(join(dir, "builder-debug.yml"), "private");
  await run();
  assert.deepEqual((await readdir(destination)).sort(), [files[0].url, files[1].url, "next-linux.yml", "SHA256SUMS-linux"].sort());
  const sums = await readFile(join(destination, "SHA256SUMS-linux"), "utf8");
  for (const row of sums.trim().split("\n")) {
    const [digest, name] = row.split("  ");
    assert.equal(digest, createHash("sha256").update(await readFile(join(destination, name))).digest("hex"));
  }
  await assert.rejects(run(), /EEXIST/);
});

test("mismatched version, broken digest, missing installer and path traversal block staging", async (t) => {
  const { files, writeFeed, run, spec } = await fixture(t);
  await assert.rejects(runWithWrongVersion(), /version/);
  async function runWithWrongVersion() {
    const version = spec.version;
    spec.version = "0.9.0";
    try { await run(); } finally { spec.version = version; }
  }
  files.pop();
  await writeFeed();
  await assert.rejects(run(), /Incomplete/);
  files[0].sha512 = "corrupt";
  await writeFeed();
  await assert.rejects(run(), /Invalid release artifact/);
  files[0].url = "../outside.pacman";
  await writeFeed();
  await assert.rejects(run(), /Unexpected release filename/);
});

for (const [platform, feed, names] of [
  ["mac", "latest-mac.yml", ["arm64.zip", "arm64.dmg", "x64.zip", "x64.dmg"]],
  ["win", "latest.yml", ["x64.exe"]],
]) {
  test(platform + " requires a complete stable feed with blockmaps", async (t) => {
    const { dir, destination } = await fixture(t);
    const spec = release("v1.0.0", "1.0.0");
    const files = [];
    const run = () => stage(spec, platform, dir, destination);
    const update = () => writeFile(join(dir, feed), stringify({ version: spec.version, files }));
    await update();
    for (const name of names) {
      await assert.rejects(run(), /Incomplete/);
      const url = "Klein-1.0.0-" + platform + "-" + name;
      const sha512 = createHash("sha512").update(name).digest("base64");
      await writeFile(join(dir, url), name);
      await writeFile(join(dir, url + ".blockmap"), "blockmap");
      files.push({ url, sha512 });
      await update();
    }
    await run();
    const contents = await readdir(destination);
    assert.ok(contents.includes(feed));
    assert.equal(contents.filter((name) => name.endsWith(".blockmap")).length, names.length);
  });
}

test("daily releases skip the same UTC day and identical source trees on later days", () => {
  const previous = { created_at: "2026-12-25T23:59:59Z", tree: "abc" };
  assert.equal(skipReason("2026-12-25", "abc", undefined), "");
  assert.match(skipReason("2026-12-25", "def", previous), /today/);
  assert.match(skipReason("2026-12-26", "abc", previous), /unchanged/);
  assert.equal(skipReason("2026-12-26", "def", previous), "");
});

test("only failed builds give their stable version back", () => {
  const states = { 1: "success", 2: "failure", 3: undefined, 4: "success", 5: "error" };
  const builds = ["v1.0.0", "v1.0.1", "v1.0.2", "v1.1.0-next.4", "v1.0.3"].map((description, i) => ({ id: i + 1, description }));
  assert.deepEqual(reservedTags([...builds, { id: 6 }], ({ id }) => states[id]), ["v1.0.0", "v1.0.2"]);
});

test("versions follow the manifest first, then the newest stable release", () => {
  assert.equal(stableVersion("1.0.0", ["", "v0.1.0-next.9"], "minor"), "1.0.0");
  assert.equal(stableVersion("1.0.0", ["v1.0.0"], "minor"), "1.1.0");
  assert.equal(stableVersion("1.0.0", ["v1.0.0", "v1.0.3"], "minor"), "1.1.0");
  assert.equal(stableVersion("1.0.0", ["v1.0.3"], "patch"), "1.0.4");
  assert.equal(stableVersion("1.0.0", ["v1.4.2"], "major"), "2.0.0");
  assert.equal(stableVersion("2.0.0", ["v1.4.2"], "minor"), "2.0.0");
  assert.throws(() => stableVersion("1.0.0", ["v1.0.0"], "huge"), /patch, minor or major/);
});

test("stable drafts advance past previous reservations and tags, respecting explicit version bumps", () => {
  assert.equal(stableVersion("0.1.0", []), "0.1.0");
  assert.equal(stableVersion("0.1.0", ["v0.1.10", "v0.1.9", "v1.0.0-next.20"]), "0.1.11");
  assert.equal(stableVersion("0.2.0", ["v0.1.10"]), "0.2.0");
  assert.equal(stableVersion("0.2.0", ["v0.2.0"]), "0.2.1");
  assert.throws(() => stableVersion("0.1.0-next.1", []), /stable/);
});
