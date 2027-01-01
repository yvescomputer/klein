import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildIslandBlur, buildNative } from "./native/build-native.mjs";

await mkdir("dist", { recursive: true });
// Hashed renderer chunks from an earlier build would otherwise pile up in dist/.
await rm("dist/chunks", { recursive: true, force: true });
const { version } = JSON.parse(await readFile("package.json", "utf8"));

/**
 * Heavy renderer engines only some chats need (KaTeX for formulas, CodeMirror
 * for the composer's Vim mode) are imported through `./<name>.js`, which is
 * synchronous in tests and dev tools; the packaged renderer gets
 * `./<name>.lazy.ts` instead, which loads the engine as its own chunk.
 */
const lazyRendererEngines = {
  name: "lazy-renderer-engines",
  setup(builder) {
    builder.onResolve({ filter: /^\.\/(?:math|vim)-engine\.js$/ }, (args) => ({
      path: join(args.resolveDir, args.path.replace(/\.js$/, ".lazy.ts")),
    }));
  },
};

// The extension runs in a browser origin. Package the same controls and font
// with its popup so it works offline and has no dependency on the app window.
async function buildBrowserExtension() {
  const out = "dist/browser-extension";
  await rm(out, { recursive: true, force: true });
  await cp("resources/browser-extension", out, { recursive: true, preserveTimestamps: true });
  await cp("src/renderer/controls.css", join(out, "controls.css"), { preserveTimestamps: true });
  await cp("font/files/outremer-latin.woff2", join(out, "geist.woff2"), { preserveTimestamps: true });
}

// Klein's window in Hayai (window/), which KLEIN_WINDOW=hayai opens instead of the page. Until it
// takes the page's place a build has it only when asked, as it needs Rust.
async function buildWindow() {
  if (process.env.KLEIN_BUILD_WINDOW !== "1") return;
  await promisify(execFile)("cargo", ["build", "--release", "--locked", "-p", "klein-window"], { cwd: "window", maxBuffer: 64 * 1024 * 1024 });
  const name = process.platform === "win32" ? "klein-window.exe" : "klein-window";
  await mkdir("dist/native", { recursive: true });
  await cp(join(process.env.CARGO_TARGET_DIR ?? "window/target", "release", name), join("dist/native", name));
}

await Promise.all([
  buildBrowserExtension(),
  cp("src/main/dictation-worker.cjs", "dist/dictation-worker.cjs"),
  build({
    entryPoints: ["src/main/dictation-models.ts"],
    outfile: "dist/dictation-models.mjs",
    platform: "node",
    format: "esm",
  }),
  build({
    entryPoints: ["src/main/main.ts"],
    outfile: "dist/main.js",
    define: { KLEIN_BUILD_ID: JSON.stringify(crypto.randomUUID()) },
    bundle: true,
    platform: "node",
    format: "esm",
    external: [
      "electron",
      "ws",
      "onnxruntime-node",
      "@touchifyapp/volumecontrol",
      "pulseaudio.js",
      "@klein-kit/core",
      "@klein-kit/client",
      "@klein-kit/server",
      "@klein-kit/orchestrate",
      "@klein-kit/computer",
    ],
    // Bundled CommonJS deps (selfsigned, electron-updater) require() node
    // builtins and electron, which an ESM bundle has no `require` for unless
    // one is provided.
    banner: {
      js: 'import { createRequire as __kleinCreateRequire } from "node:module"; const require = __kleinCreateRequire(import.meta.url);',
    },
    sourcemap: true,
  }),
  // The databases' upkeep, a worker thread of the main process.
  build({
    entryPoints: ["src/main/storage-worker.ts"],
    outfile: "dist/storage-worker.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    sourcemap: true,
  }),
  // The klein-computer MCP server: self-contained (agents run it with Klein's
  // binary as Node, from outside the asar), so nothing is external.
  build({
    entryPoints: ["src/computer-mcp/server.ts"],
    outfile: "dist/computer-mcp.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    define: { KLEIN_VERSION: JSON.stringify(version) },
    sourcemap: true,
  }),
  // The klein-threads MCP server, self-contained the same way.
  build({
    entryPoints: ["src/threads-mcp/server.ts"],
    outfile: "dist/threads-mcp.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    define: { KLEIN_VERSION: JSON.stringify(version) },
    sourcemap: true,
  }),
  cp("skills", "dist/skills", { recursive: true }),
  // The klein-visualize MCP server, self-contained the same way.
  build({
    entryPoints: ["src/visualize-mcp/server.ts"],
    outfile: "dist/visualize-mcp.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    define: { KLEIN_VERSION: JSON.stringify(version) },
    sourcemap: true,
  }),
  // The klein-sites MCP server, self-contained the same way.
  build({
    entryPoints: ["src/sites-mcp/server.ts"],
    outfile: "dist/sites-mcp.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    define: { KLEIN_VERSION: JSON.stringify(version) },
    sourcemap: true,
  }),
  // The klein-checklist MCP server, self-contained the same way.
  build({
    entryPoints: ["src/checklist-mcp/server.ts"],
    outfile: "dist/checklist-mcp.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    define: { KLEIN_VERSION: JSON.stringify(version) },
    sourcemap: true,
  }),
  // Klein's site service: serves Tailscale sites from a systemd user service
  // (or LaunchAgent) with Klein's binary as Node, so they outlive Klein.
  build({
    entryPoints: ["src/site-server/main.ts"],
    outfile: "dist/site-server.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    sourcemap: false,
  }),
  // The browser extension's native-messaging host: self-contained, as the MCP
  // server is (the browser runs it with Klein's binary as Node).
  build({
    entryPoints: ["src/browser-host/main.ts"],
    outfile: "dist/browser-host.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    sourcemap: true,
  }),
  // `klein` on PATH (build/linux/klein), run by Klein's Electron as Node.
  build({
    entryPoints: ["src/cli.ts"],
    outfile: "dist/cli.js",
    bundle: true,
    platform: "node",
    format: "esm",
    // Packages come from the app's node_modules, as for main.js: the SDK's
    // agents load files of their own, and `klein chat`'s React must be Ink's.
    packages: "external",
    sourcemap: true,
  }),
  build({
    entryPoints: ["src/preload.ts"],
    outfile: "dist/preload.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    sourcemap: true,
  }),
  // The island: Klein's notifications along the bottom of the screen (main/island.ts).
  build({
    entryPoints: ["src/island/preload.ts"],
    outfile: "dist/island-preload.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    sourcemap: true,
  }),
  build({
    entryPoints: ["src/island/island.ts"],
    outfile: "dist/island.js",
    bundle: true,
    format: "iife",
    sourcemap: true,
  }),
  cp("src/island/island.html", "dist/island.html"),
  cp("src/island/island.css", "dist/island.css"),
  // The window's renderer: an ES module, minified, with engines only some
  // chats need (KaTeX, CodeMirror) split into chunks it loads on demand, so
  // startup parses about a quarter of what one unminified bundle held.
  build({
    entryPoints: { renderer: "src/renderer/renderer.tsx" },
    outdir: "dist",
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    bundle: true,
    format: "esm",
    splitting: true,
    minify: true,
    legalComments: "none",
    target: "chrome130",
    plugins: [lazyRendererEngines],
    define: { "process.env.NODE_ENV": '"production"' },
    sourcemap: true,
  }),
  // The window's one stylesheet. Its fonts are copied below, under the names it uses.
  build({
    entryPoints: { klein: "src/renderer/ui/style.css" },
    outdir: "dist",
    bundle: true,
    minify: true,
    external: ["*.woff2"],
    target: "chrome130",
  }),
  cp("src/renderer/index.html", "dist/index.html"),
  // The island's page shares the controls.
  cp("src/renderer/controls.css", "dist/controls.css"),
  cp("node_modules/@xterm/xterm/css/xterm.css", "dist/xterm.css"),
  // Outremer, Klein's own typeface (font/README.md), under the names the sheets already use. The italics
  // are drawn: without them every *emphasis* in a reply is the upright slanted by the browser.
  ...["", "-mono"].flatMap((face) => ["latin", "latin-ext", "latin-italic", "latin-ext-italic"].map((part) =>
    cp(`font/files/outremer${face}-${part}.woff2`, `dist/fonts/geist${face}-${part}.woff2`),
  )),
  cp("font/LICENSE.md", "dist/fonts/LICENSE.md"),
  // Box drawing has no letters in it, so it is still Geist Mono's.
  cp("node_modules/@fontsource-variable/geist-mono/files/geist-mono-symbols2-wght-normal.woff2", "dist/fonts/geist-mono-symbols2.woff2"),
  // pdf.js for the document pane, loaded the first time a PDF opens (renderer/pdf.ts):
  // the library, its worker, and the CMaps, fonts and image decoders it reads,
  // all from Klein's own files.
  ...["pdf.min.mjs", "pdf.worker.min.mjs"].map((file) => cp(`node_modules/pdfjs-dist/build/${file}`, `dist/pdfjs/${file}`)),
  ...["cmaps", "standard_fonts", "wasm"].map((dir) =>
    cp(`node_modules/pdfjs-dist/${dir}`, `dist/pdfjs/${dir}`, { recursive: true }),
  ),
  // pdf.js again, for a native window, which has no page to run it in (main/native-surfaces.ts).
  writeFile("dist/pdf.html", `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src 'self' data:; connect-src 'self'">
<title>Klein PDF</title>
`),
  // KaTeX's stylesheet and the fonts it sets formulas in; woff2 is the only kind Chromium asks for.
  cp("node_modules/katex/dist/katex.min.css", "dist/katex/katex.min.css"),
  cp("node_modules/katex/dist/fonts", "dist/katex/fonts", { recursive: true, filter: (path) => !/\.(?:woff|ttf)$/.test(path) }),
  // Klein Computer's helpers: klein-input, klein-screen and klein-nnp on Linux (shipped via
  // linux.extraResources), "Klein Computer.app" on macOS (mac.extraFiles, into
  // Contents/Helpers). Each is skipped, with a warning, on other OSes or
  // without its toolchain.
  buildNative("dist/native"),
  buildWindow(),
  // The island's blur on macOS (main/island.ts), beside main.js which loads it.
  buildIslandBlur("dist/island-blur.node"),
]);
