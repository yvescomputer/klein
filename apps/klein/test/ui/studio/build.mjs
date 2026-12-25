// Rebuilds only what the window draws over an existing dist: about two seconds.
import { build } from "esbuild";
import { cp } from "node:fs/promises";
import { join } from "node:path";
await cp(process.argv[2], "dist", { recursive: true, filter: (path) => !path.includes("/dist/chunks") && !path.endsWith(".map") });
await Promise.all([
  build({
    entryPoints: { renderer: "src/renderer/renderer.tsx" }, outdir: "dist", entryNames: "[name]", chunkNames: "chunks/[name]-[hash]",
    bundle: true, format: "esm", splitting: true, target: "chrome130", logLevel: "error", preserveSymlinks: false, jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "lazy", setup(b) { b.onResolve({ filter: /^\.\/(?:math|vim)-engine\.js$/ }, (a) => ({ path: join(a.resolveDir, a.path.replace(/\.js$/, ".lazy.ts")) })); } }],
  }),
  build({ entryPoints: { klein: "src/renderer/ui/style.css" }, outdir: "dist", bundle: true, external: ["*.woff2"], target: "chrome130", logLevel: "error" }),
  cp("src/renderer/controls.css", "dist/controls.css"),
  cp("src/renderer/index.html", "dist/index.html"),
]);
