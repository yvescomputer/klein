// electron-builder artifactBuildCompleted hook: puts pacman optdepends into
// the built package.
//
// package.json passes them to fpm as `pacman.fpm: ["--pacman-optional-depends",
// "grim: ...", ...]`, which fpm accepts, but fpm 1.17 (what electron-builder
// 26 downloads) writes .PKGINFO from a differently named attribute, so they
// never reach the package (`pacman -Qip` shows "Optional Deps: None"). This
// adds them to .PKGINFO and updates its digest in .MTREE (and the artifact's
// hash for latest-linux.yml), and does nothing once fpm writes optdepends
// itself.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const run = promisify(execFile);
const big = { maxBuffer: 64 * 1024 * 1024, encoding: "buffer" };

/** The values of every `--pacman-optional-depends <value>` pair. */
export function optionalDepends(fpmArgs = []) {
  const values = [];
  for (let i = 0; i < fpmArgs.length - 1; i++) {
    if (fpmArgs[i] === "--pacman-optional-depends") values.push(fpmArgs[++i]);
  }
  return values;
}

/** .PKGINFO with `optdepend = ...` lines after the depends (or at the end). */
export function withOptDepends(pkginfo, optdepends) {
  const lines = pkginfo.replace(/\n$/, "").split("\n");
  const added = optdepends.map((dep) => `optdepend = ${dep}`);
  let at = lines.length;
  for (let i = 0; i < lines.length; i++) if (lines[i].startsWith("depend = ")) at = i + 1;
  lines.splice(at, 0, ...added);
  return `${lines.join("\n")}\n`;
}

/** The .MTREE text with the ./.PKGINFO entry's size and digests replaced. */
export function withPkginfoDigest(mtree, pkginfo) {
  const data = Buffer.from(pkginfo);
  const md5 = createHash("md5").update(data).digest("hex");
  const sha256 = createHash("sha256").update(data).digest("hex");
  let found = false;
  const out = mtree
    .split("\n")
    .map((line) => {
      if (!line.startsWith("./.PKGINFO ")) return line;
      found = true;
      return line
        .replace(/ size=\d+/, ` size=${data.length}`)
        .replace(/ md5digest=[0-9a-f]+/, ` md5digest=${md5}`)
        .replace(/ sha256digest=[0-9a-f]+/, ` sha256digest=${sha256}`);
    })
    .join("\n");
  if (!found) throw new Error(".MTREE has no ./.PKGINFO entry");
  return out;
}

function compressionFlag(head) {
  if (head[0] === 0xfd && head.toString("latin1", 1, 5) === "7zXZ") return "-J";
  if (head.readUInt32LE(0) === 0xfd2fb528) return "--zstd";
  if (head[0] === 0x1f && head[1] === 0x8b) return "-z";
  if (head.toString("latin1", 0, 3) === "BZh") return "-j";
  return undefined;
}

/** Rewrites a .pacman package in place (needs bsdtar). Returns false when nothing was needed. */
export async function addOptDepends(file, optdepends) {
  if (optdepends.length === 0) return false;
  const pkginfo = (await run("bsdtar", ["-xOf", file, ".PKGINFO"], big)).stdout.toString("utf8");
  if (/^optdepend = /m.test(pkginfo)) return false;
  const flag = compressionFlag((await readFile(file)).subarray(0, 8));
  if (!flag) throw new Error(`${file}: unknown package compression`);

  const work = await mkdtemp(join(tmpdir(), "klein-pacman-"));
  try {
    const newInfo = withOptDepends(pkginfo, optdepends);
    const mtree = gunzipSync((await run("bsdtar", ["-xOf", file, ".MTREE"], big)).stdout).toString("utf8");
    await writeFile(join(work, ".PKGINFO"), newInfo, { mode: 0o644 });
    await writeFile(join(work, ".MTREE"), gzipSync(withPkginfoDigest(mtree, newInfo)), { mode: 0o644 });
    const entries = (await run("bsdtar", ["-tf", file], big)).stdout.toString("utf8").split("\n");
    const meta = [".MTREE", ".PKGINFO"];
    if (entries.includes(".INSTALL")) {
      await writeFile(join(work, ".INSTALL"), (await run("bsdtar", ["-xOf", file, ".INSTALL"], big)).stdout, { mode: 0o644 });
      meta.splice(1, 0, ".INSTALL");
    }
    // Everything else is copied entry by entry, owners and modes intact.
    const rest = join(work, "rest.tar");
    await run("bsdtar", ["-cf", rest, "--exclude", ".MTREE", "--exclude", ".PKGINFO", "--exclude", ".INSTALL", `@${file}`]);
    const next = join(dirname(file), `.${Date.now()}.pacman.tmp`);
    await run("bsdtar", ["-c", flag, "-f", next, "--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root", "-C", work, ...meta, `@${rest}`]);
    await rename(next, file);
    return true;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export default async function artifactBuildCompleted(event) {
  if (!event.file?.endsWith(".pacman")) return;
  const optdepends = optionalDepends(event.packager?.config?.pacman?.fpm);
  if (!(await addOptDepends(event.file, optdepends))) return;
  // electron-builder hashed the package before this hook; latest-linux.yml
  // is written from these fields afterwards, so they must match the new file.
  if (event.updateInfo) {
    const data = await readFile(event.file);
    event.updateInfo.sha512 = createHash("sha512").update(data).digest("base64");
    event.updateInfo.size = data.length;
  }
  console.log(`  • added ${optdepends.length} pacman optdepends  file=${event.file}`);
}
