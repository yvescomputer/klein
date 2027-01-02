// Runs in Electron: shows each sample and writes where everything is. See reference.sh.
const { app, BrowserWindow, nativeTheme } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const [run, out] = process.env.PROSE_DIRS.split(":");
const DUMP = `(() => {
  const r2 = (v) => Math.round(v * 1000) / 1000;
  const walk = (e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    const n = { tag: e.tagName.toLowerCase(), box: [r2(r.x), r2(r.y), r2(r.width), r2(r.height)] };
    if (e.getAttribute("class")) n.class = e.getAttribute("class");
    n.color = s.color; if (s.backgroundColor !== "rgba(0, 0, 0, 0)") n.bg = s.backgroundColor;
    n.font = [s.fontSize, s.fontWeight, s.lineHeight].join(" ");
    if (n.tag === "svg") return n;
    const kids = [];
    for (const c of e.childNodes) {
      if (c.nodeType === 1) { kids.push(walk(c)); continue; }
      if (c.nodeType !== 3 || !c.data.trim()) continue;
      const lines = [], range = document.createRange(); let at = 0;
      for (const ch of c.data) {
        range.setStart(c, at); range.setEnd(c, at + ch.length); at += ch.length;
        const b = [...range.getClientRects()].pop();
        if (!b) { if (lines.length) lines[lines.length - 1][4] += ch; continue; }
        const last = lines[lines.length - 1];
        if (last && Math.abs(last[1] - b.y) < 2 && b.x >= last[0] + last[2] - 1) { last[2] = r2(b.right - last[0]); last[4] += ch; }
        else lines.push([r2(b.x), r2(b.y), r2(b.width), r2(b.height), ch]);
      }
      if (lines.length) kids.push({ lines });
    }
    if (kids.length) n.kids = kids;
    return n;
  };
  return JSON.stringify(walk(document.getElementById("root").firstElementChild));
})()`;
app.whenReady().then(async () => {
  nativeTheme.themeSource = process.env.THEME ?? "dark";
  const win = new BrowserWindow({ width: 1000, height: 1400, show: true, frame: false, webPreferences: { backgroundThrottling: false } });
  win.webContents.on("console-message", (e) => console.log(e.message ?? ""));
  await win.loadFile(run + "/index.html");
  await win.webContents.executeJavaScript("document.fonts.ready.then(() => 1)");
  const jobs = JSON.parse(readFileSync(run + "/jobs.json", "utf8")), all = {};
  for (const j of jobs) {
    try {
      await win.webContents.executeJavaScript(`window.${j.call}(...${JSON.stringify(j.args)}); document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))).then(() => 1)`);
      all[j.name] = { call: j.call, args: j.args, ...JSON.parse(await win.webContents.executeJavaScript(DUMP)) };
      if (j.picture) { await new Promise((r) => setTimeout(r, 250)); writeFileSync(`${out}/${j.name}.png`, (await win.webContents.capturePage()).toPNG()); }
    } catch (e) { console.log("failed", j.name, e); }
  }
  writeFileSync(out + "/layout.json", JSON.stringify(all));
  app.exit(0);
});
