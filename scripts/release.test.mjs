import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stringify } from "yaml";
import { release, stage } from "./release.mjs";

test("stable and next tags select distinct branches and feeds", () => {
  assert.deepEqual(release("v1.2.3", "1.2.3"), { branch: "main", channel: "latest", version: "1.2.3" });
  assert.deepEqual(release("v1.0.0-next.2", "1.0.0-next.2"), { branch: "next", channel: "next", version: "1.0.0-next.2" });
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
