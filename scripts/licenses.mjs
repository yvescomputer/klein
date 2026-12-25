// Inventory installed production dependencies, plus files copied by build.mjs.
// Never import dependency code or fetch license text during packaging.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const desktop = join(root, "apps", "klein");
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
const extraAssets = ["electron", "pdfjs-dist", "@fontsource-variable/geist-mono"];
const knownExpressions = new Set([
  "MIT", "0BSD", "BSD-3-Clause", "Apache-2.0", "(MPL-2.0 OR Apache-2.0)", "ISC",
  "Python-2.0", "BlueOak-1.0.0", "(MIT OR CC0-1.0)", "OFL-1.1",
]);

// These exact tarballs omit a top-level license. Preserve source attributions
// where present. For the other two, identify the author as listed in metadata.
const supplementalMIT = new Map([
  ["onnxruntime-node@1.31.1", "Copyright (c) Microsoft Corporation. All rights reserved."],
  ["onnxruntime-common@1.31.1", "Copyright (c) Microsoft Corporation. All rights reserved."],
  ["yoga-layout@3.2.1", "Copyright (c) Meta Platforms, Inc. and affiliates."],
  ["lazy-val@1.0.5", "Package author: Vladimir Krivosheev"],
  ["@alcalzone/ansi-tokenize@0.1.3", "Package author: AlCalzone"],
]);

function licenseFiles(dir, subdir = "") {
  return readdirSync(join(dir, subdir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|notice|copyright|ofl|third.party)/i.test(entry.name))
    .map(({ name }) => subdir ? subdir + "/" + name : name)
    .sort();
}

function notices(dir, id, pkg) {
  if (!knownExpressions.has(pkg.license)) {
    throw new Error(`Review the license for ${id} before packaging (${pkg.license ?? "missing declaration"})`);
  }
  const files = licenseFiles(dir);
  if (pkg.name === "pdfjs-dist") {
    for (const subdir of ["cmaps", "standard_fonts", "wasm"]) files.push(...licenseFiles(dir, subdir));
  }
  if (files.length) {
    return files.map((name) => {
      const text = read(join(dir, name));
      if (!text || text.includes("\0")) throw new Error(`Invalid license file for ${id} in ${name}`);
      return name + "\n\n" + text;
    }).join("\n\n");
  }
  const credit = supplementalMIT.get(id);
  if (!credit || pkg.license !== "MIT") throw new Error(`Missing license text for ${id}`);
  // The root LICENSE adds terms of Klein's own; the packages carry the plain MIT text.
  const mit = read(join(root, "packages", "core", "LICENSE"));
  const body = mit.indexOf("Permission is hereby granted");
  if (body < 0 || !mit.startsWith("MIT License")) throw new Error("Review the supplemental MIT terms");
  return `MIT License (supplemental text)\n\n${credit}\n\n${mit.slice(body)}`;
}

export function inventory(app = desktop, assets = extraAssets) {
  const workspace = dirname(dirname(app));
  const seen = new Set();
  const entries = new Map();
  function visit(dir, assetOnly = false) {
    if (seen.has(dir)) return;
    seen.add(dir);
    const manifest = join(dir, "package.json");
    const pkg = JSON.parse(read(manifest));
    const id = pkg.name + "@" + pkg.version;
    if (dir !== app && dirname(dir) !== join(workspace, "packages")) {
      entries.set(id, { license: pkg.license, text: notices(dir, id, pkg) });
    }
    // For copied assets, the installer/build dependencies aren't distributed.
    if (assetOnly) return;
    const resolver = createRequire(manifest);
    const dependencies = { ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies };
    for (const name of new Set([...Object.keys(dependencies), ...(dir === app ? assets : [])])) {
      // Follow pnpm's links including peer variants. Reading manifests by
      // path also works for packages that hide package.json behind exports.
      const base = resolver.resolve.paths(name + "/package.json")
        .filter((path) => path.startsWith(workspace + sep))
        .map((path) => join(path, name))
        .find((path) => existsSync(join(path, "package.json")));
      if (!base) {
        if (pkg.optionalDependencies?.[name] || pkg.peerDependenciesMeta?.[name]?.optional) continue;
        throw new Error(`Missing dependency ${name} required by ${id}`);
      }
      visit(realpathSync(base), dir === app && assets.includes(name));
    }
  }
  visit(app);
  return entries;
}

export function render(entries) {
  const ids = [...entries.keys()].sort();
  const index = ids.map((id) => id + "  " + entries.get(id).license);
  const sections = ids.map((id) => id + "\n\n" + entries.get(id).text);
  return ["Klein desktop third-party notices\n\n" + index.join("\n"), ...sections].join("\n\n" + "=".repeat(72) + "\n\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const entries = inventory();
  mkdirSync(join(desktop, "dist"), { recursive: true });
  writeFileSync(join(desktop, "dist", "THIRD-PARTY-NOTICES.txt"), render(entries));
  console.log(`Desktop notices written for ${entries.size} package versions.`);
}
