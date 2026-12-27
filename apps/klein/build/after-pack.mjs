// electron-builder's afterPack hook, for every packaged build:
//
// - A smoke test. Pi loads klein-kit's permission gate as a separate process,
//   which can't read inside app.asar, so the gate and what it imports must sit
//   unpacked beside it, or every Pi chat in the installed app exits at once.
// - On macOS, Electron's fuses, flipped right before electron-builder signs.
//   Klein.app's signature is what Klein Computer's helper checks before it
//   serves anyone (apps/klein/native/klein-computer-mac, Launcher.swift): only
//   Klein's main process may start it, because the helper carries the user's
//   Accessibility and Screen Recording grants. These fuses keep Klein.app from
//   being started as something else that would pass that check:
//   - RunAsNode off: `ELECTRON_RUN_AS_NODE=1 Klein -e 'spawn(helper)'` would be
//     a plain Node shell with Klein's signature.
//   - NODE_OPTIONS and --inspect off: the same through `--require` or a debugger.
//   - Embedded asar integrity on, and the app only from app.asar: the code that
//     runs is the code that was signed.
//   Only on macOS: the Linux agent desktop's supervisor runs Klein's binary as
//   Node (klein-kit/packages/computer/src/supervisor.ts), and nothing there relies on
//   Klein's code signature.
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const UNPACKED = [
  "node_modules/@klein-kit/core/package.json",
  "node_modules/@klein-kit/core/dist/providers/pi/permission-gate.js",
  "node_modules/@klein-kit/core/dist/providers/pi/protocol.js",
];

/** The fuses Klein.app ships with, in electron-builder's `electronFuses` form. */
export const MAC_FUSES = {
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true,
  // Flipping fuses breaks an ad-hoc signature (arm64 needs one to run at all); the real signature follows.
  resetAdHocDarwinSignature: true,
};

export default async function afterPack(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  const mac = electronPlatformName === "darwin" || electronPlatformName === "mas";
  const resources = mac
    ? join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Resources")
    : join(appOutDir, "resources");
  const missing = UNPACKED.filter((path) => !existsSync(join(resources, "app.asar.unpacked", path)));
  if (missing.length > 0) {
    throw new Error(`Not unpacked from app.asar, so Pi can't load them: ${missing.join(", ")}`);
  }
  // node-pty and onnxruntime-node use Node-API. Keep the native modules
  // installed by pnpm (npmRebuild: false), including macOS and Windows
  // prebuilds. The shell helper must be executable before code signing.
  const pty = join(resources, "app.asar.unpacked", "node_modules", "node-pty");
  const prebuilds = join(pty, "prebuilds");
  const platform = mac ? "darwin" : electronPlatformName;
  const candidates = [join(pty, "build", "Release")];
  if (existsSync(prebuilds)) {
    for (const name of readdirSync(prebuilds)) {
      if (name.startsWith(platform + "-")) candidates.push(join(prebuilds, name));
    }
  }
  const binding = platform === "win32" ? "conpty.node" : "pty.node";
  const bin = candidates.find((dir) => existsSync(join(dir, binding)));
  if (!bin) throw new Error(`Missing unpacked terminal binding for ${platform}: ${binding}`);
  if (!mac) return;
  const helper = join(bin, "spawn-helper");
  if (!existsSync(helper)) throw new Error("Missing unpacked node-pty spawn-helper.");
  chmodSync(helper, 0o755);
  const fuses = await packager.generateFuseConfig(MAC_FUSES);
  await packager.addElectronFuses(context, fuses);
}
