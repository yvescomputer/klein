const releases = "https://github.com/yvescomputer/klein/releases";
const api = "https://api.github.com/repos/yvescomputer/klein/releases";
const dialog = document.querySelector("#downloads");
const channels = dialog.querySelectorAll(".channels button");
const status = dialog.querySelector("#release-status");
const list = dialog.querySelector("#installers");
const notes = dialog.querySelector("#release-link");

const installers = [
  ["mac-arm64.dmg", "macOS", "Apple silicon"],
  ["mac-x64.dmg", "macOS", "Intel"],
  ["linux-x86_64.AppImage", "Linux", "AppImage · x64"],
  ["linux-x64.pacman", "Arch Linux", "pacman · x64"],
  ["win-x64.exe", "Windows", "Installer · x64"],
];

async function latest(channel, signal, page = 1) {
  // GitHub's latest endpoint excludes prereleases. Nightlies use the next feed.
  const nightly = channel === "nightly";
  const response = await fetch(api + (nightly ? "?per_page=10&page=" + page : "/latest"), { signal });
  if (!response.ok) throw new Error("Release lookup failed");
  const data = await response.json();
  const release = nightly
    ? data.filter(r => r.prerelease && !r.draft && r.published_at && /^v\d+\.\d+\.\d+-next\.\d+$/.test(r.tag_name))
      .sort((a, b) => b.published_at.localeCompare(a.published_at))[0]
    : data;
  if (nightly && !release && response.headers.get("Link")?.includes('rel="next"')) {
    return latest(channel, signal, page + 1);
  }
  if (!release || release.draft || !release.published_at ||
      (!nightly && (release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)))) {
    throw new Error("No published release");
  }
  return release;
}

let lookup;
async function show(channel) {
  lookup?.abort();
  lookup = new AbortController();
  const { signal } = lookup;
  for (const button of channels) button.setAttribute("aria-pressed", button.value === channel);
  list.replaceChildren();
  list.setAttribute("aria-busy", "true");
  notes.href = document.querySelector(`a[data-channel="${channel}"]`).href;
  notes.textContent = "View downloads on GitHub";
  status.textContent = "Checking for the latest release…";
  try {
    const release = await latest(channel, AbortSignal.any([signal, AbortSignal.timeout(8000)]));
    if (signal.aborted) return;
    const tag = release.tag_name;
    notes.href = releases + "/tag/" + tag;
    for (const [suffix, platform, variant] of installers) {
      const name = `Klein-${tag.slice(1)}-${suffix}`;
      const url = `${releases}/download/${tag}/${name}`;
      if (!release.assets.some(asset => asset.state === "uploaded" && asset.browser_download_url === url)) continue;
      const row = dialog.querySelector("#installer").content.cloneNode(true);
      const link = row.querySelector("a");
      link.href = url;
      link.addEventListener("click", () => {
        window.tilly?.("installer_click", { channel, platform, variant, version: tag });
      });
      row.querySelector("strong").textContent = platform;
      row.querySelector("span").textContent = variant;
      list.append(row);
    }
    if (!list.children.length) throw new Error("No installers");
    status.textContent = channel === "main" ? `${tag} · Stable release` : `${tag} · Experimental`;
    notes.textContent = "Release notes and checksums";
  } catch {
    if (!signal.aborted) status.textContent = "Couldn’t load installers. Get this build on GitHub.";
  } finally {
    if (!signal.aborted) list.removeAttribute("aria-busy");
  }
}

// Keep ordinary GitHub links for new tabs, older browsers and visitors without JS.
if (dialog.showModal) {
  for (const link of document.querySelectorAll("a[data-channel]")) {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      show(link.dataset.channel);
      dialog.showModal();
    });
  }
  for (const button of channels) button.addEventListener("click", () => show(button.value));
  dialog.querySelector(".close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => lookup.abort());
}
