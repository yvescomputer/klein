#!/usr/bin/env node
/**
 * Draws Klein's mark, a Klein-blue tile with two eyes, and renders every
 * icon the apps ship from it: the PNG sizes, .icns and .ico, the Icon
 * Composer source and its compiled Assets.car, the browser extension's
 * icons and the iOS app icon.
 *
 * The in-app marks (renderer/klein-mark.tsx, klein-ios Logo.swift) draw the
 * same proportions; change them together.
 *
 * macOS only (iconutil, actool); needs rsvg-convert and ImageMagick:
 *   brew install librsvg imagemagick
 *   node build/make-icons.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const build = dirname(fileURLToPath(import.meta.url));
const app = join(build, "..");
const ios = join(app, "../klein-ios/Assets.xcassets/AppIcon.appiconset");

/** The mark's proportions, as fractions of the tile's side. */
export const MARK = {
  eyeWidth: 0.125,
  eyeHeight: 0.21,
  eyeGap: 0.14,
  // The light falls from the top left: Klein blue in the middle.
  stops: [
    [0, "#4a76ff"],
    [0.5, "#0a3ad0"],
    [1, "#001c78"],
  ],
};

/** The tile: a rounded square on macOS's icon grid (185 on an 824 tile). */
function roundedSquare(x, y, size) {
  const r = size * 0.225;
  const e = size - 2 * r;
  return `M ${x + r} ${y} h ${e} a ${r} ${r} 0 0 1 ${r} ${r} v ${e} a ${r} ${r} 0 0 1 ${-r} ${r} h ${-e} a ${r} ${r} 0 0 1 ${-r} ${-r} v ${-e} a ${r} ${r} 0 0 1 ${r} ${-r} Z`;
}

function eyes(x, y, size, fill = "#ffffff") {
  const w = size * MARK.eyeWidth;
  const h = size * MARK.eyeHeight;
  const gap = size * MARK.eyeGap;
  const left = x + (size - (2 * w + gap)) / 2;
  const top = y + (size - h) / 2;
  return [left, left + w + gap]
    .map((ex) => `<rect x="${ex.toFixed(2)}" y="${top.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" rx="${(w / 2).toFixed(2)}" fill="${fill}"/>`)
    .join("\n  ");
}

const gradient = (id) =>
  `<radialGradient id="${id}" cx="0.3" cy="0.18" r="1.2" gradientUnits="objectBoundingBox">
    ${MARK.stops.map(([at, color]) => `<stop offset="${at}" stop-color="${color}"/>`).join("\n    ")}
  </radialGradient>`;

/**
 * The tile with its lighting: a glint along the top edge and a soft shade
 * along the bottom, inside the shape. `inset` leaves room around it for a
 * drop shadow, as macOS icons do; a square tile (iOS) fills the canvas.
 */
function tile({ canvas = 1024, inset = 0, square = false, shadow = false, hammer = "" }) {
  const size = canvas - 2 * inset;
  const shape = square ? `M ${inset} ${inset} h ${size} v ${size} h ${-size} Z` : roundedSquare(inset, inset, size);
  const shifted = (dy) => (square ? `M ${inset} ${inset + dy} h ${size} v ${size} h ${-size} Z` : roundedSquare(inset, inset + dy, size));
  const glint = size * 0.014;
  const shade = size * 0.05;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas}" height="${canvas}" viewBox="0 0 ${canvas} ${canvas}">
<defs>
  ${gradient("klein")}
  <clipPath id="shape"><path d="${shape}"/></clipPath>
  <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${size * 0.018}"/></filter>
  <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${size * 0.035}"/></filter>
  <filter id="crisp" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="${size * 0.003}"/></filter>
</defs>
${shadow ? `<path d="${shifted(size * 0.014)}" fill="#000a2e" fill-opacity="0.32" filter="url(#shadow)"/>` : ""}
<path d="${shape}" fill="url(#klein)"/>
<g clip-path="url(#shape)">
  <path d="${shape} ${shifted(glint)}" fill-rule="evenodd" fill="#ffffff" fill-opacity="0.3" filter="url(#crisp)"/>
  <path d="${shape} ${shifted(-shade)}" fill-rule="evenodd" fill="#000000" fill-opacity="0.32" filter="url(#soft)"/>
</g>
  ${eyes(hammer ? inset - 64 : inset, inset, size)}${hammer}
</svg>
`;
}

function run(command, args) {
  execFileSync(command, args, { stdio: ["ignore", "ignore", "inherit"] });
}

const png = (svg, out, size) => run("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", out, svg]);

const scratch = mkdtempSync(join(tmpdir(), "klein-icons-"));

// Nightlies use the desktop tile with a hammer. Keep the browser, mobile
// and in-app marks untouched. Builder derives the platform sizes from this PNG.
const hammer = readFileSync(join(build, "hammer.svg"), "utf8");
const nightly = join(scratch, "nightly.svg");
writeFileSync(nightly, tile({ inset: 100, shadow: true, hammer }));
png(nightly, join(build, "nightly.png"), 1024);
if (process.argv.includes("--nightly-only")) process.exit(0);

// The masters. macOS's grid: an 824 tile on a 1024 canvas.
const logo = join(build, "logo.svg");
const logoSquare = join(build, "logo-square.svg");
writeFileSync(logo, tile({ canvas: 1024, inset: 100, shadow: true }));
writeFileSync(logoSquare, tile({ canvas: 1024, square: true }));

png(logo, join(build, "icon-1024.png"), 1024);
png(logo, join(build, "icon.png"), 512);
for (const size of [16, 32, 48, 64, 128, 256, 512]) png(logo, join(build, "icons", `${size}x${size}.png`), size);
for (const size of [16, 32, 48, 128]) png(logo, join(app, "resources/browser-extension/icons", `icon-${size}.png`), size);

// .icns, for macOS before Icon Composer icons.
const iconset = join(scratch, "icon.iconset");
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  png(logo, join(iconset, `icon_${size}x${size}.png`), size);
  png(logo, join(iconset, `icon_${size}x${size}@2x.png`), size * 2);
}
run("iconutil", ["-c", "icns", iconset, "-o", join(build, "icon.icns")]);

// .ico, for Windows.
const icoParts = [16, 24, 32, 48, 64, 128, 256].map((size) => {
  const out = join(scratch, `ico-${size}.png`);
  png(logo, out, size);
  return out;
});
run("magick", [...icoParts, join(build, "icon.ico")]);

// iOS: a full square without alpha; the system rounds it.
const iosPng = join(scratch, "ios.png");
png(logoSquare, iosPng, 1024);
run("magick", [iosPng, "-background", "#002fa7", "-alpha", "remove", "-alpha", "off", join(ios, "icon-1024.png")]);

// Icon Composer: the system draws the tile and its glass; it gets the
// gradient as its fill and the eyes as the one layer.
const composer = join(build, "Klein.icon");
mkdirSync(join(composer, "Assets"), { recursive: true });
writeFileSync(
  join(composer, "Assets/eyes.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
  ${eyes(0, 0, 1024)}
</svg>
`,
);
const srgb = (hex) =>
  "srgb:" +
  [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(5)).join(",") +
  ",1.00000";
writeFileSync(
  join(composer, "icon.json"),
  JSON.stringify(
    {
      fill: { "linear-gradient": [srgb(MARK.stops[0][1]), srgb(MARK.stops[2][1])], orientation: { start: { x: 0.3, y: 0 }, stop: { x: 0.7, y: 1 } } },
      groups: [{ layers: [{ "image-name": "eyes.svg", name: "eyes" }] }],
      "supported-platforms": { squares: "shared" },
    },
    null,
    2,
  ) + "\n",
);
const compiled = join(scratch, "compiled");
mkdirSync(compiled);
run("actool", [
  composer,
  "--compile", compiled,
  "--app-icon", "Klein",
  "--platform", "macosx",
  "--minimum-deployment-target", "11.0",
  "--output-partial-info-plist", join(compiled, "info.plist"),
]);
run("cp", [join(compiled, "Assets.car"), join(build, "compiled-icon/Assets.car")]);
run("cp", [join(compiled, "Klein.icns"), join(scratch, "composer-preview.icns")]);

console.log(`Icons written. Scratch (Icon Composer preview): ${scratch}`);
