// Only the next release channel uses this config. Keep the package metadata
// name and app ID stable so existing profiles and update feeds still work.
const { build } = require("../package.json");
const name = "Klein (Nightly)";
const icon = "build/nightly.png";

module.exports = {
  ...build,
  // The Arch CLI launches /opt/Klein/klein. Rename just the desktop entry there.
  productName: process.platform === "linux" ? build.productName : name,
  icon,
  mac: {
    ...build.mac,
    // The stable Icon Composer catalog takes precedence over a custom icon.
    extendInfo: {},
    extraResources: build.mac.extraResources.filter(({ to }) => to !== "Assets.car"),
  },
  dmg: { ...build.dmg, title: name + " ${version}" },
  linux: {
    ...build.linux,
    icon,
    desktop: { ...build.linux.desktop, entry: { ...build.linux.desktop.entry, Name: name } },
    extraResources: build.linux.extraResources.map((resource) =>
      resource.to === "icon.png" ? { ...resource, from: icon } : resource),
  },
};
