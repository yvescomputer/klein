import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { findMacHelper, MAC_HELPER_BUNDLE, MAC_HELPER_EXECUTABLE } from "@klein-kit/computer";
import afterPack, { MAC_FUSES } from "../build/after-pack.mjs";
import { isSwiftCompileError, macArchs } from "../native/build-native.mjs";

describe("Klein Computer's macOS helper build", () => {
  it("ships the helper where Klein looks for it", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      build: { mac: { extraFiles?: Array<{ from: string; to: string }>; extraResources?: Array<{ from: string; to: string }> } };
    };
    expect(pkg.build.mac.extraFiles).toContainEqual({ from: `dist/native/${MAC_HELPER_BUNDLE}`, to: `Helpers/${MAC_HELPER_BUNDLE}` });
    expect(pkg.build.mac.extraFiles).toContainEqual({ from: "dist/native/klein-browser-host", to: "Helpers/klein-browser-host" });
    expect(pkg.build.mac.extraResources).toContainEqual({ from: "dist/browser-extension", to: "browser-extension" });
    // extraFiles land in Klein.app/Contents/; Electron's resourcesPath is Contents/Resources.
    const contents = join(mkdtempSync(join(tmpdir(), "klein-app-")), "Klein.app", "Contents");
    const entry = pkg.build.mac.extraFiles!.find((file) => file.from.endsWith(MAC_HELPER_BUNDLE))!;
    const executable = join(contents, entry.to, "Contents", "MacOS", MAC_HELPER_EXECUTABLE);
    mkdirSync(dirname(executable), { recursive: true });
    writeFileSync(executable, "");
    expect(findMacHelper({ resourcesPath: join(contents, "Resources") })).toBe(executable);
  });

  it("builds this Mac's architecture unless KLEIN_MAC_ARCHS names others", () => {
    expect(macArchs({}, "arm64")).toEqual(["arm64"]);
    expect(macArchs({}, "x64")).toEqual(["x86_64"]);
    expect(macArchs({ KLEIN_MAC_ARCHS: "arm64 x86_64" }, "arm64")).toEqual(["arm64", "x86_64"]);
    expect(macArchs({ KLEIN_MAC_ARCHS: "x86_64,x86_64" }, "arm64")).toEqual(["x86_64"]);
    expect(macArchs({ KLEIN_MAC_ARCHS: " " }, "x64")).toEqual(["x86_64"]);
  });

  it("fails on a compile error in the helper, and only skips for a missing toolchain or SDK", () => {
    expect(isSwiftCompileError("/k/Sources/KleinComputerMac/AX.swift:12:5: error: cannot find 'x' in scope")).toBe(true);
    expect(isSwiftCompileError("/k/Package.swift:3:1: error: expected expression")).toBe(true);
    expect(isSwiftCompileError("error: unable to lookup item 'PlatformPath' from command line toolchain")).toBe(false);
    expect(isSwiftCompileError("xcrun: error: unable to find utility \"xctest\", not a developer tool or in PATH")).toBe(false);
    expect(isSwiftCompileError("ScreenCaptureKit.swiftinterface:4:8: error: module compiled with Swift 6.1 cannot be imported")).toBe(false);
  });
});

describe("Klein.app's Electron fuses", () => {
  /** A packed app with the Pi gate and native terminal files unpacked. */
  function packedApp(platform: string, includeHelper = true): string {
    const out = mkdtempSync(join(tmpdir(), "klein-pack-"));
    const resources = platform === "darwin" ? join(out, "Klein.app", "Contents", "Resources") : join(out, "resources");
    for (const path of [
      ...(platform === "linux" ? ["node_modules/node-pty/build/Release/pty.node"] :
        platform === "win32" ? ["node_modules/node-pty/prebuilds/win32-x64/conpty.node"] :
          ["node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
            ...(includeHelper ? ["node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper"] : [])]),
      "node_modules/@klein-kit/core/package.json",
      "node_modules/@klein-kit/core/dist/providers/pi/permission-gate.js",
      "node_modules/@klein-kit/core/dist/providers/pi/protocol.js",
    ]) {
      const file = join(resources, "app.asar.unpacked", path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
    }
    return out;
  }

  function packager() {
    const calls: unknown[][] = [];
    return {
      calls,
      appInfo: { productFilename: "Klein" },
      generateFuseConfig: async (fuses: unknown) => {
        calls.push(["generate", fuses]);
        return { generated: fuses };
      },
      addElectronFuses: async (context: unknown, fuses: unknown) => {
        calls.push(["add", context, fuses]);
      },
    };
  }

  it("turns off running as Node, NODE_OPTIONS and the inspector on macOS, and checks the asar", async () => {
    expect(MAC_FUSES).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
    });
    const mac = packager();
    const context = { appOutDir: packedApp("darwin"), electronPlatformName: "darwin", packager: mac };
    await afterPack(context);
    if (process.platform !== "win32") {
      const helper = join(context.appOutDir, "Klein.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper");
      expect(statSync(helper).mode & 0o111).toBe(0o111);
    }
    expect(mac.calls).toEqual([
      ["generate", MAC_FUSES],
      ["add", context, { generated: MAC_FUSES }],
    ]);
  });

  it("rejects a Mac build missing the terminal helper before signing", async () => {
    await expect(afterPack({
      appOutDir: packedApp("darwin", false), electronPlatformName: "darwin", packager: packager(),
    })).rejects.toThrow("spawn-helper");
  });

  it("leaves Linux and Windows alone (the Linux supervisor runs Klein as Node)", async () => {
    for (const platform of ["linux", "win32"]) {
      const other = packager();
      await afterPack({ appOutDir: packedApp(platform), electronPlatformName: platform, packager: other });
      expect(other.calls).toEqual([]);
    }
  });
});
