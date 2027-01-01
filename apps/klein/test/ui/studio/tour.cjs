// Walks everything Klein can open and records each control's role and name, so
// a change to the look can be checked against how it was (tour-diff.mjs). It finds
// its way by accessible names and menu commands only, never by class names.
const { writeFileSync, readFileSync } = require("node:fs");
module.exports = async ({ js, ready, click, key, type, menu, wait, shot, web }) => {
  const part = JSON.parse(readFileSync("/work/tour-part.json", "utf8")).part;
  const seen = {};
  const problems = [];
  await js(`window.__names = (root) => {
    const roles = { BUTTON: "button", A: "link", INPUT: "field", TEXTAREA: "field", SELECT: "field", SUMMARY: "button", IFRAME: "frame" };
    const norm = (s) => s.replace(/\\s+/g, " ").replace(/\\d+/g, "#").replace(/, This computer is under load/, "").replace(/#[smhdw]( #[smhdw])*/g, "#").trim().slice(0, 90);
    const label = (e) => {
      const by = e.getAttribute("aria-labelledby");
      return e.getAttribute("aria-label") ?? (by ? by.split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ") : null)
        ?? (e.labels?.[0]?.textContent || null) ?? (e.textContent.trim() || e.getAttribute("title") || e.getAttribute("placeholder") || "");
    };
    const out = new Set();
    for (const e of root.querySelectorAll("button,a[href],input,textarea,select,summary,iframe,[role]")) {
      if (!e.checkVisibility({ visibilityProperty: true })) continue;
      const role = e.getAttribute("role") ?? roles[e.tagName] ?? "";
      if (["presentation", "none", "group", "img", "document", "application", "option", "listbox", "list", "listitem", "separator", "tablist"].includes(role)) continue;
      const name = norm(label(e));
      if (name) out.add(role + "|" + name);
    }
    return [...out];
  }; 0`);
  const note = async (where) => { await wait(200); seen[where] = [...new Set([...(seen[where] ?? []), ...await js(`window.__names(document.body)`)])]; };
  /** Clicks the first visible control whose accessible name matches. */
  const press = (pattern, scope = "body", button = "click") => js(`(() => {
    const re = ${pattern};
    const e = [...document.querySelectorAll(${JSON.stringify(scope)} + " :is(button,a,summary,[role=button],[role=tab],[role=menuitem],[role=menuitemradio],[role=combobox],[role=row])")]
      .find((e) => e.checkVisibility({ visibilityProperty: true }) && re.test(e.getAttribute("aria-label") ?? e.textContent.trim() ?? ""));
    if (!e) return false;
    if (${JSON.stringify(button)} === "context") { const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.x + 20, clientY: r.y + 8 })); }
    else { e.focus(); e.click(); }
    return true;
  })()`);
  const step = async (name, act, { esc = 1 } = {}) => {
    try {
      const ok = await act();
      if (ok === false) problems.push(name + ": not found");
      await wait(300);
      await note(name);
    } catch (error) { problems.push(name + ": " + error.message); }
    for (let i = 0; i < esc; i++) await key("Escape");
    await wait(80);
  };
  const expandAll = async () => {
    for (let i = 0; i < 4; i++) {
      const n = await js(`(() => { let n = 0; for (const e of document.querySelectorAll("#workspace [aria-expanded=false]:not([aria-haspopup])")) if (e.checkVisibility({visibilityProperty:true}) && n < 60) { e.click(); n++; } return n; })()`);
      await wait(250);
      if (!n) break;
    }
  };
  const openNav = async () => {
    if (await js(`!!document.querySelector("#chats-sidebar")?.checkVisibility({visibilityProperty:true, opacityProperty:true})`)) return;
    await menu("toggle-history"); await wait(350);
  };

  if (part === "chat") {
    await step("window", async () => {}, { esc: 0 });
    await step("navigation", openNav, { esc: 0 });
    await step("chat menu", async () => { await openNav(); return js(`(() => { const e = [...document.querySelectorAll("#chats-sidebar [data-tab-id]")].find(e => e.checkVisibility()); if (!e) return false; const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent("contextmenu", {bubbles:true, cancelable:true, clientX:r.x+20, clientY:r.y+8})); return true; })()`); });
    await step("project menu", async () => { await openNav(); return js(`(() => { const e = [...document.querySelectorAll("#chats-sidebar [data-project-id], #chats-sidebar [data-group-key] button")].find(e => e.checkVisibility()); if (!e) return false; const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent("contextmenu", {bubbles:true, cancelable:true, clientX:r.x+20, clientY:r.y+8})); return true; })()`); });
    await step("sort and filter", async () => { await openNav(); return press(/sort|filter|view/i, "#chats-sidebar"); });
    await step("transcript", expandAll, { esc: 0 });
    await step("context", () => press(/^(Pin context|Context)$/));
    await step("permission", () => press(/^Permission/));
    await step("model", () => press(/model|^Claude Code|Opus/i, "#workspace"));
    await step("commands", async () => { await js(`document.querySelector('#workspace [aria-label="Message"]:not([disabled])')?.focus()`); await type("/"); await wait(300); });
    await step("clear", async () => { await key("Backspace"); }, { esc: 0 });
    await step("mentions", async () => { await type("@"); await wait(400); });
    await step("clear", async () => { await key("Backspace"); }, { esc: 0 });
    await step("typed", async () => { await type("Check this"); }, { esc: 0 });
    for (let i = 0; i < 9; i++) await key("Backspace"); await key("Backspace");
    await step("search", () => menu("search"));
    await step("find", () => menu("find"));
    for (const n of [2, 3, 4]) await step("chat " + n, async () => { await key("PageDown", ["control"]); await wait(500); await expandAll(); }, { esc: 0 });
    await step("rename", async () => { await openNav(); await js(`[...document.querySelectorAll("#chats-sidebar [data-tab-id]")].find(e=>e.checkVisibility())?.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:60,clientY:200}))`); await wait(250); return press(/^Rename/); });
  }
  if (part === "start") {
    await step("new chat", () => menu("new-tab"), { esc: 0 });
    await step("folder picker", () => press(/project|folder|klein-kit|notebook/i, "#workspace"));
    await step("computer picker", () => press(/computer|studio|where/i, "#workspace"));
    await step("agent picker", () => press(/model|agent|Claude|Codex/i, "#workspace"));
    await step("drafting", async () => { await js(`[...document.querySelectorAll('[aria-label="Message"]')].find(e=>e.checkVisibility())?.focus()`); await type("Hello"); }, { esc: 0 });
  }
  if (part === "settings") {
    await menu("settings"); await ready("[role=dialog]");
    for (const name of ["General", "Appearance", "Chats", "Archived chats", "Models", "Tools and MCP", "Machines", "Computer use", "Usage", "Help and about"]) {
      await step("settings: " + name, async () => {
        const ok = await press(new RegExp("^" + name), "[role=dialog]"); await wait(350);
        await js(`document.querySelectorAll("[role=dialog] details").forEach(d => d.open = true)`);
        return ok;
      }, { esc: 0 });
      if (name === "Machines") for (const page of ["Connections", "Terminal", "Files"]) await step("machines: " + page, () => press(new RegExp("^" + page), "[role=dialog]"), { esc: 0 });
    }
    await step("settings search", async () => { await js(`document.querySelector("[role=dialog] input[type=search], [role=dialog] input")?.focus()`); await type("theme"); }, { esc: 0 });
  }
  if (part === "dialogs") {
    for (const row of ["Import chats", "background", "Clean up worktrees", "Connect a phone", "Project settings", "Keyboard shortcuts"]) await step("command: " + row, async () => { await menu("search"); await wait(200); await type(row); await wait(400); await key("Enter"); await wait(500); }, { esc: 2 });
  }
  if (part === "surfaces") {
    await wait(900);
    for (const name of ["Files", "Document", "Computer", "Checklist", "Changes", "Run"]) await step("surface: " + name, () => press(new RegExp("^" + name), "[role=tablist]"), { esc: 0 });
    await step("surface menu", () => press(/^Files/, "[role=tablist]", "context"));
  }
  if (part === "panels") {
    await step("launcher", () => press(/^Show side panel/), { esc: 0 });
    for (const command of ["review", "run", "checklist"]) await step(command, () => menu(command), { esc: 0 });
    await step("tab menu", () => press(/Files|Changes|Run/, "[role=tablist]", "context"));
    await step("maximize", () => press(/maximi[sz]e|fill|expand/i), { esc: 0 });
  }
  // A chat with a run of many agents under way: in the thread, beside it, and with everything opened.
  const runs = { claude: /^Check the offline queue/, codex: /^profile_windows/, antigravity: /^@docs/ };
  if (runs[part]) {
    await step("run", async () => {}, { esc: 0 });
    await step("run launcher", () => press(/^Show side panel/), { esc: 0 });
    await step("run panel", () => press(/^Open in the side panel/, "#workspace"), { esc: 0 });
    await step("run agent", () => press(runs[part]), { esc: 0 });
    await step("run opened", expandAll, { esc: 0 });
  }
  writeFileSync(`/shots/tour-${part}.json`, JSON.stringify({ seen, problems }, null, 1));
  console.log("tour", part, new Set(Object.values(seen).flat()).size, "controls", problems.length ? "problems: " + problems.join("; ") : "");
  if (process.env.STUDIO_SHOT !== "0") await shot("tour-" + part);
};
