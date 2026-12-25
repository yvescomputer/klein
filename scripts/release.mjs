// Validate a checked-out desktop release and stage only the files named by
// electron-builder's update feed. Run from the monorepo root.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";

export function release(tag, version) {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-next\.(0|[1-9]\d*))?$/.exec(tag);
  if (!match || match[0] !== tag || tag !== "v" + version) {
    throw new Error("Expected vX.Y.Z or vX.Y.Z-next.N matching apps/klein/package.json");
  }
  return match[4] === undefined
    ? { version, channel: "latest", branch: "main" }
    : { version, channel: "next", branch: "next" };
}

async function digest(path, algorithm, format) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest(format);
}

const platforms = {
  linux: { suffix: "-linux", extensions: ["AppImage", "pacman"] },
  win: { suffix: "", extensions: ["exe"] },
  mac: { suffix: "-mac", extensions: ["zip", "dmg"] },
};

export async function stage({ version, channel }, platform, source, destination) {
  const target = platforms[platform];
  if (!target?.extensions) throw new Error("Unsupported release platform");
  const feed = channel + target.suffix + ".yml";
  const info = parse(await readFile(join(source, feed), "utf8"));
  if (info.version !== version || !Array.isArray(info.files)) throw new Error("Invalid feed version or files");
  const names = new Set([feed]);
  for (const { url, size, sha512 } of info.files) {
    const ext = url.split(".").at(-1);
    if (!target.extensions.includes(ext) || !url.startsWith("Klein-" + version + "-" + platform + "-")
        || !/^[a-zA-Z0-9_.-]+$/.test(url) || names.has(url)) {
      throw new Error("Unexpected release filename");
    }
    const path = join(source, url);
    const file = await lstat(path);
    if (!file.isFile() || !file.size || (size !== undefined && size !== file.size)
        || sha512 !== await digest(path, "sha512", "base64")) {
      throw new Error("Invalid release artifact " + url);
    }
    names.add(url);
    if (platform !== "linux") names.add(url + ".blockmap");
  }
  for (const extension of target.extensions) {
    for (const arch of platform === "mac" ? ["arm64", "x64"] : [null]) {
      if (!info.files.some(({ url }) => url.endsWith((arch ? "-" + arch : "") + "." + extension))) {
        throw new Error("Incomplete release feed for " + platform);
      }
    }
  }

  // Fresh staging directory. Leftovers, logs, config and unpacked files stay local.
  await mkdir(destination);
  const checksums = [];
  for (const name of [...names].sort()) {
    const from = join(source, name);
    if (!(await lstat(from)).isFile()) throw new Error("Expected a regular file");
    const to = join(destination, name);
    await copyFile(from, to);
    checksums.push(await digest(to, "sha256", "hex") + "  " + name);
  }
  await writeFile(join(destination, "SHA256SUMS-" + platform), checksums.join("\n") + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , action, tag, platform] = process.argv;
  const { version } = JSON.parse(await readFile("apps/klein/package.json", "utf8"));
  const spec = release(tag, version);
  if (action === "check") {
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
    if (git("rev-parse", "refs/tags/" + tag + "^{commit}") !== git("rev-parse", "HEAD")) {
      throw new Error("Check out the release tag first");
    }
    git("merge-base", "--is-ancestor", "HEAD", "origin/" + spec.branch);
    if (git("status", "--porcelain")) throw new Error("Release checkout must be clean");
    console.log(spec.channel);
  } else if (action === "stage") {
    await stage(spec, platform, "apps/klein/release", "release");
  } else {
    throw new Error("Usage: node scripts/release.mjs check|stage TAG [linux|win|mac]");
  }
}
