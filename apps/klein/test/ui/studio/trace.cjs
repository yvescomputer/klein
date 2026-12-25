// Which style rules streaming pays for (same PROFILE_PATCH as perf.cjs): recalcs, slow selectors, invalidations.
const { contentTracing } = require("electron"); const fs = require("fs");
module.exports = async ({ js, wait, key, type, web, stub }) => {
  const sent = []; stub("session:prompt", (_, r) => { sent.push(r); });
  await js(`[...document.querySelectorAll("#workspace .cm-content")].find(e=>e.checkVisibility({visibilityProperty:true})).focus()`); await key("i"); await type("go on"); await key("Escape"); await key("Enter"); await wait(700);
  const r = sent[0]; const ev = (e) => web.send("klein:events", [{ sessionId: r.sessionId, event: { provider: "claude", sessionId: r.sessionId, turnId: r.input.turnId, timestamp: Date.now(), ...e } }]);
  ev({ type: "turn.started" }); await wait(300);
  await contentTracing.startRecording({ included_categories: ["devtools.timeline", "blink", "disabled-by-default-blink.debug", "disabled-by-default-devtools.timeline.invalidationTracking"] });
  for (let i = 0; i < 80; i++) { ev({ type: "message.delta", text: "word " }); await wait(16); }
  const file = await contentTracing.stopRecording(); const t = JSON.parse(fs.readFileSync(file)).traceEvents;
  const u = t.filter((e) => /UpdateLayoutTree|RecalcStyle/.test(e.name) && e.dur); const el = u.map((e) => e.args.elementCount ?? 0).sort((a, b) => a - b);
  console.log("TRACE recalcs", u.length, "ms", (u.reduce((a, e) => a + e.dur, 0) / 1000).toFixed(0), "elements median", el[el.length >> 1], "max", el.at(-1));
  const sel = {}; for (const e of t) for (const s of e.args?.selector_stats?.selector_timings ?? []) { const x = (sel[s.selector] ??= { us: 0, n: 0, m: 0 }); x.us += s["elapsed (us)"]; x.n += s.match_attempts; x.m += s.match_count; }
  console.log(Object.entries(sel).sort((a, b) => b[1].us - a[1].us).slice(0, 8).map(([s, x]) => `${(x.us / 1000).toFixed(1)}ms n${x.n} m${x.m} ${s.slice(0, 150)}`).join("\n"));
  const inv = {}; for (const e of t) if (/Invalidat/.test(e.name)) { const d = e.args.data ?? {}; const k = [e.name, d.reason, d.extraData, (d.nodeName ?? "").slice(0, 70), d.selectorPart].join(" | "); inv[k] = (inv[k] ?? 0) + 1; }
  console.log(Object.entries(inv).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, n]) => n + " " + k).join("\n"));
};
