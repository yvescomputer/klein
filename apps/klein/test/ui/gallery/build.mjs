// Independent offline preview. Keep its build outside the packaged desktop files.
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const out = resolve("out/ui-gallery");
const css = "src/renderer/styles.css";
await mkdir(resolve(out, "fonts"), { recursive: true });
// The gallery runs in a regular browser, where Electron's nativeTheme is
// unavailable. Let the mode picker select the same rules as the app.
for (const sheet of ["controls.css", "styles.css"]) {
  const source = await readFile(`src/renderer/${sheet}`, "utf8");
  const scoped = source.replaceAll(
    /@media \(prefers-color-scheme: dark\)\s*\{(\s*:root\s*\{)?/g,
    (_, root) => '@scope (:root[data-preview-mode="dark"]) {' + (root ? "\n  :scope {" : ""),
  );
  await writeFile(resolve(out, sheet), scoped);
}
await copyFile("test/ui/gallery/index.html", resolve(out, "index.html"));
for (const [, path, family, range, italic] of (await readFile(css, "utf8")).matchAll(
  /url\("(fonts\/(geist(?:-mono)?)-(latin-ext|latin|symbols2)(-italic)?\.woff2)"\)/g,
)) {
  const file = range === "symbols2"
    ? `node_modules/@fontsource-variable/${family}/files/${family}-${range}-wght-normal.woff2`
    : `font/files/${family.replace("geist", "outremer")}-${range}${italic ?? ""}.woff2`;
  await copyFile(file, resolve(out, path));
}
await build({
  entryPoints: ["test/ui/gallery/gallery.tsx"],
  outfile: resolve(out, "gallery.js"),
  format: "iife",
  bundle: true,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
console.log(pathToFileURL(resolve(out, "index.html")).href);
