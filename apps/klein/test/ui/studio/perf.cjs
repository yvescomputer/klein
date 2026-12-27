// What streaming a reply costs, in main-thread CPU ms: PROFILE_PATCH='{"composerVimMode":true}' SCALE=1 run.sh perf.cjs <out>. Compare with the commit before.
module.exports = async ({ js, wait, key, type, web, stub }) => {
  const sent = []; stub("session:prompt", (_, r) => { sent.push(r); });
  await js(`[...document.querySelectorAll("#workspace .cm-content")].find(e=>e.checkVisibility({visibilityProperty:true})).focus()`); await key("i"); await type("go on"); await key("Escape"); await key("Enter"); await wait(700);
  const r = sent[0]; const ev = (e) => web.send("klein:events", [{ sessionId: r.sessionId, event: { provider: "claude", sessionId: r.sessionId, turnId: r.input.turnId, timestamp: Date.now(), ...e } }]);
  web.debugger.attach(); await web.debugger.sendCommand("Performance.enable", { timeDomain: "threadTicks" });
  const m = async () => Object.fromEntries((await web.debugger.sendCommand("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  ev({ type: "turn.started" }); await wait(300);
  const words = "The retry helper now waits a little longer after each failure, and `sleep()` keeps **aborts** out of it. ".split(" ");
  const a = await m();
  for (let i = 0; i < 400; i++) { ev({ type: "message.delta", text: words[i % words.length] + (i % 40 === 39 ? "\n\n" : " ") }); await wait(16); }
  const b = await m(); const d = (k) => ((b[k] - a[k]) * (/Count/.test(k) ? 1 : 1000)).toFixed(0);
  const c = await m(); for (let i = 0; i < 6; i++) { await key("PageDown", ["control"]); await wait(350); } const e = await m();
  console.log("PERF stream ms: task", d("TaskDuration"), "script", d("ScriptDuration"), "style", d("RecalcStyleDuration"), "layout", d("LayoutDuration"), "| 6 switches task", ((e.TaskDuration - c.TaskDuration) * 1000).toFixed(0), "| nodes", e.Nodes, "heap MB", (e.JSHeapUsedSize / 1e6).toFixed(0));
};
