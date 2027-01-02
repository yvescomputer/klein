// Evaluated in Klein's page: what is visible, where it is and how it looks, as the reference for the Hayai window.
(() => {
  const props = ["color","backgroundColor","backgroundImage","fontFamily","fontSize","fontWeight","lineHeight","letterSpacing","textAlign",
    "borderTopWidth","borderRightWidth","borderBottomWidth","borderLeftWidth","borderTopColor","borderBottomColor","borderTopLeftRadius","borderBottomRightRadius",
    "boxShadow","opacity","transform","filter","backdropFilter","paddingTop","paddingRight","paddingBottom","paddingLeft","gap","display","flexDirection","alignItems","justifyContent",
    "overflowX","overflowY","textOverflow","whiteSpace","cursor","zIndex","position","transition","animationName","outlineStyle","outlineWidth","outlineColor","outlineOffset","clipPath"];
  const dull = { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none", borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px",
    borderTopLeftRadius: "0px", borderBottomRightRadius: "0px", boxShadow: "none", opacity: "1", transform: "none", filter: "none", backdropFilter: "none", letterSpacing: "normal",
    paddingTop: "0px", paddingRight: "0px", paddingBottom: "0px", paddingLeft: "0px", gap: "normal", textAlign: "start", overflowX: "visible", overflowY: "visible", textOverflow: "clip",
    whiteSpace: "normal", cursor: "auto", zIndex: "auto", position: "static", transition: "all", animationName: "none", flexDirection: "row", alignItems: "normal", justifyContent: "normal", outlineStyle: "none", outlineOffset: "0px", clipPath: "none" };
  const look = (e, pseudo) => {
    const s = getComputedStyle(e, pseudo), out = {};
    for (const p of props) if (s[p] !== dull[p]) out[p] = s[p];
    if (!s.borderTopWidth.startsWith("0") || !s.borderBottomWidth.startsWith("0")) {} else { delete out.borderTopColor; delete out.borderBottomColor; }
    if (!out.outlineStyle) { delete out.outlineWidth; delete out.outlineColor; }
    return out;
  };
  // What never stops moving looks different in every picture.
  const endless = new Set(document.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().endTime === Infinity).map((a) => a.effect.target));
  /** Where the letters are, line by line: the box of a button or a block says little about that. */
  const linesOf = (texts) => {
    const lines = [], range = document.createRange();
    for (const t of texts) {
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) {
        const last = lines.at(-1);
        if (!r.width) continue;
        if (last && Math.abs(last[1] - r.y) < 2) { const end = Math.max(last[0] + last[2], r.right); last[0] = Math.min(last[0], r.x); last[2] = end - last[0]; }
        else lines.push([r.x, r.y, r.width, r.height]);
      }
    }
    return lines.slice(0, 200).map((l) => l.map(r1));
  };
  const r1 = (v) => Math.round(v * 100) / 100;
  const walk = (e) => {
    if (!e.checkVisibility({ visibilityProperty: true })) return null;
    const r = e.getBoundingClientRect();
    const node = { tag: e.tagName.toLowerCase(), box: [r1(r.x), r1(r.y), r1(r.width), r1(r.height)] };
    if (e.id) node.id = e.id;
    const cls = e.getAttribute("class"); if (cls) node.class = cls;
    for (const a of ["role", "aria-label", "aria-expanded", "aria-selected", "aria-checked", "aria-haspopup", "aria-hidden", "placeholder", "title"]) if (e.hasAttribute(a)) node[a] = e.getAttribute(a);
    const texts = [...e.childNodes].filter((n) => n.nodeType === 3), text = texts.map((n) => n.textContent).join("").trim();
    if (text) {
      node.text = text.slice(0, 2000); node.lines = linesOf(texts);
      // With code or a link in the middle, `text` has holes.
      if (e.children.length) node.words = e.textContent.trim().slice(0, 4000);
    }
    if ((e.tagName === "TEXTAREA" || e.tagName === "INPUT") && e.value) node.value = e.type === "password" ? "" : e.value.slice(0, 2000);
    if (endless.has(e)) node.endless = true;
    node.style = look(e);
    for (const p of ["::before", "::after"]) { const c = getComputedStyle(e, p).content; if (c !== "none" && c !== "normal") node[p] = { content: c, ...look(e, p), width: getComputedStyle(e, p).width, height: getComputedStyle(e, p).height }; }
    if (node.tag === "svg") { node.svg = e.outerHTML.slice(0, 3000); return node; }
    const kids = [...e.children].map(walk).filter(Boolean); if (kids.length) node.kids = kids;
    return node;
  };
  const vars = {}; const rs = getComputedStyle(document.documentElement);
  for (const sheet of document.styleSheets) try { for (const rule of sheet.cssRules) if (rule.style) for (const p of rule.style) if (p.startsWith("--") && !(p in vars)) { const v = rs.getPropertyValue(p).trim(); if (v) vars[p] = v; } } catch {}
  return JSON.stringify({ size: [innerWidth, innerHeight], root: { ...document.documentElement.dataset, class: document.documentElement.className },
    // The demo's times count from when the page loaded, and "24m ago" from now.
    clock: { loaded: Math.round(performance.timeOrigin), now: Date.now(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone }, vars, tree: walk(document.body) });
})()
