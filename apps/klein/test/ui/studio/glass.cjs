// Is what lies behind glass really out of focus? Judged on pixels: styles can ask for a blur and
// still show sharp words (a frosted or masked ancestor is enough). Fails if any do.
//   DATA=fixture SCALE=1 test/ui/studio/run.sh test/ui/studio/glass.cjs <out-dir>
module.exports = async ({ js, web, wait, menu, key, ready, shot }) => {
  let bad = 0;
  const judge = async (where, wanted) => {
    await wait(400);
    const all = await measure({ js, web, wait });
    if (!all.some((glass) => glass.name.includes(wanted))) { bad++; console.error("NOT THERE", where, wanted); }
    for (const glass of all) if (glass.behind > 8 && glass.share > 0.2 && glass.through > 4) { bad++; console.error("SHARP THROUGH", where, JSON.stringify(glass)); }
    await shot("glass-" + where);
  };
  const press = (selector) => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility({ visibilityProperty: true }))?.click()`);

  // A chat that streams holds on to its end until a wheel turns.
  for (let i = 0; i < 14; i++) { web.sendInputEvent({ type: "mouseWheel", x: 800, y: 400, deltaX: 0, deltaY: 120, canScroll: true }); await wait(25); }
  await js(`(() => { const p = [...document.querySelectorAll(".thread .markdown p")].find((e) => e.checkVisibility() && e.textContent.length > 25), r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); p.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })); })()`);
  await judge("add-to-chat", "annotate-offer");
  await press(".annotate-offer"); await judge("comment", "annotate-pill");
  await js(`document.querySelector(".annotate-pill input")?.focus()`); await key("Escape");
  await press(".pearl .model-trigger"); await judge("model", "choice-panel"); await key("Escape");
  await menu("new-tab"); await wait(300);
  await press(".composer-tray .tray-picker:last-of-type button"); await judge("computer", "tray-menu"); await key("Escape");
  await menu("search"); await judge("search", "overlay"); await key("Escape");
  if (bad) throw new Error(bad + " pieces of glass don't blur");
  console.log("all glass blurs");
};

/** For every frosted element: how much of the sharpness behind it comes through, 0 to 1. */
async function measure({ js, web, wait }) {
  const list = await js(`(() => {
    window.__glass = []; const out = [];
    const nm = (e, p) => e.tagName.toLowerCase() + "." + [...e.classList].slice(0,3).join(".") + p;
    for (const e of document.querySelectorAll("body *")) {
      if (e instanceof SVGElement || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      for (const p of ["", "::before", "::after"]) {
        const s = getComputedStyle(e, p || null); if (p && (s.content === "none" || s.content === "normal")) continue;
        if (s.backdropFilter === "none" || s.maskImage !== "none") continue;
        const r = e.getBoundingClientRect(); const x = Math.max(0, r.x), y = Math.max(0, r.y), w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y;
        if (w < 24 || h < 16) continue;
        out.push({ i: __glass.push(e) - 1, name: nm(e, p), x, y, w, h });
      }
    }
    return out;
  })()`);
  const grab = async (r) => { await js("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))"); const m = await web.capturePage({ x: Math.ceil(r.x) + 5, y: Math.ceil(r.y) + 5, width: Math.max(8, Math.floor(r.w) - 10), height: Math.max(6, Math.floor(r.h) - 10) }); return { b: m.toBitmap(), ...m.getSize() }; };
  // Painted, not on its way: the reading holds twice in a row.
  const settled = async (r) => { await wait(90); let last = edge(await grab(r)); for (let i = 0; i < 8; i++) { await wait(60); const now = edge(await grab(r)); if (Math.abs(now - last) < 1.5) return now; last = now; } return last; };
  // The steepest steps between neighbouring pixels: letters have them, blurred letters don't.
  const edge = ({ b, width, height }) => { const d = []; for (let y = 0; y < height; y++) for (let x = 1; x < width; x++) { const i = (y * width + x) * 4; d.push(Math.abs(b[i] - b[i - 4]) + Math.abs(b[i + 1] - b[i - 3]) + Math.abs(b[i + 2] - b[i - 2])); } d.sort((a, c) => c - a); return d.slice(0, Math.max(6, d.length / 400 | 0)).reduce((a, c) => a + c, 0) / Math.max(6, d.length / 400 | 0) / 3; };
  const res = [];
  for (const g of list) {
    // Its own words go, and so does whatever else lies over it.
    await js(`(() => { const e = __glass[${g.i}], s = document.createElement("style"); s.id = "__g";
      s.textContent = "*{transition:none!important}[data-glass-test],[data-glass-test]::placeholder{color:transparent!important;border-color:transparent!important;caret-color:transparent!important}[data-glass-test]>*,[data-glass-test]>* *{visibility:hidden!important}[data-glass-over]{visibility:hidden!important}[data-glass-over] *{visibility:hidden!important}";
      document.head.append(s); e.setAttribute("data-glass-test", "");
      const r = e.getBoundingClientRect();
      for (const o of __glass) { if (o === e || o.contains(e) || e.contains(o)) continue; const q = o.getBoundingClientRect(); if (q.right > r.x && q.x < r.right && q.bottom > r.y && q.y < r.bottom) o.setAttribute("data-glass-over", ""); }
      return true; })()`);
    const on = await settled(g);
    await js(`__glass[${g.i}].style.setProperty("opacity", "0", "important")`);
    const off = await settled(g);
    await js(`(() => { const e = __glass[${g.i}]; e.style.removeProperty("opacity"); e.removeAttribute("data-glass-test"); document.querySelectorAll("[data-glass-over]").forEach((o) => o.removeAttribute("data-glass-over")); document.getElementById("__g").remove(); })()`);
    res.push({ name: g.name, behind: +off.toFixed(1), through: +on.toFixed(1), share: +(on / off).toFixed(2) });
  }
  return res;
}
