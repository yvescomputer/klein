import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { addOptDepends, optionalDepends, withOptDepends, withPkginfoDigest } from "../build/pacman-optdepends.mjs";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const PKGINFO = "pkgname = klein\npkgver = 0.1.0-1\ndepend = gtk3\ndepend = nss\nlicense = MIT\n";

function hasBsdtar(): boolean {
  try {
    execFileSync("bsdtar", ["--version"]);
    return true;
  } catch {
    return false;
  }
}

describe("pacman optdepends", () => {
  it("reads the fpm flags from package.json", () => {
    expect(optionalDepends(["--pacman-optional-depends", "grim: screenshots", "--other", "x", "--pacman-optional-depends", "wtype: typing"])).toEqual([
      "grim: screenshots",
      "wtype: typing",
    ]);
    expect(optionalDepends(undefined)).toEqual([]);
  });

  it("adds optdepend lines after the depends", () => {
    expect(withOptDepends(PKGINFO, ["grim: screenshots"])).toBe(
      "pkgname = klein\npkgver = 0.1.0-1\ndepend = gtk3\ndepend = nss\noptdepend = grim: screenshots\nlicense = MIT\n",
    );
  });

  it("updates the .PKGINFO digest in .MTREE", () => {
    const mtree = "#mtree\n./.PKGINFO time=1.0 size=10 md5digest=aa sha256digest=bb\n./usr time=1.0 type=dir\n";
    const sha = createHash("sha256").update("new").digest("hex");
    expect(withPkginfoDigest(mtree, "new")).toContain(`./.PKGINFO time=1.0 size=3 md5digest=${createHash("md5").update("new").digest("hex")} sha256digest=${sha}`);
    expect(() => withPkginfoDigest("#mtree\n", "x")).toThrow();
  });

  it.skipIf(process.platform !== "linux" || !hasBsdtar())("rewrites a real package, keeping every other entry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "klein-pkg-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, "root");
    await mkdir(join(root, "usr", "bin"), { recursive: true });
    await writeFile(join(root, "usr", "bin", "klein"), "#!/bin/sh\n", { mode: 0o755 });
    await writeFile(join(root, ".PKGINFO"), PKGINFO);
    await writeFile(join(root, ".INSTALL"), "post_install() { :; }\n");
    execFileSync("bsdtar", ["-czf", join(root, ".MTREE"), "--format=mtree", "--options=!all,use-set,type,uid,gid,mode,time,size,md5,sha256,link", "-C", root, ".PKGINFO", ".INSTALL", "usr"]);
    const pkg = join(dir, "klein-0.1.0.pacman");
    execFileSync("bsdtar", ["-cJf", pkg, "--uid", "0", "--gid", "0", "-C", root, ".MTREE", ".INSTALL", ".PKGINFO", "usr"]);

    expect(await addOptDepends(pkg, ["grim: screenshots", "wtype: typing"])).toBe(true);
    const info = execFileSync("bsdtar", ["-xOf", pkg, ".PKGINFO"]).toString();
    expect(info).toContain("optdepend = grim: screenshots\noptdepend = wtype: typing\n");
    const mtree = gunzipSync(execFileSync("bsdtar", ["-xOf", pkg, ".MTREE"])).toString();
    expect(mtree).toContain(`sha256digest=${createHash("sha256").update(info).digest("hex")}`);
    const listing = execFileSync("bsdtar", ["-tvf", pkg]).toString();
    expect(listing.split("\n").filter(Boolean).map((line) => line.split(/\s+/).at(-1))).toEqual([
      ".MTREE", ".INSTALL", ".PKGINFO", "usr/", "usr/bin/", "usr/bin/klein",
    ]);
    expect(listing).toMatch(/-rwxr-xr-x\s+0 (root|0)\s+(root|0)\s+10 .* usr\/bin\/klein/);
    // Running it again changes nothing.
    expect(await addOptDepends(pkg, ["grim: screenshots"])).toBe(false);
  });
});
