// The model picker: what it opens with, one agent's models, the accounts, a search, a narrow box.
//   DATA=empty SIZE=1100x720 THEME=light test/ui/studio/run.sh test/ui/studio/models.cjs <out-dir>
// TOUR_PART=film saves the frames of one walk through it, with a drawn pointer, instead.
const assert = require("node:assert/strict");
const { mkdirSync, writeFileSync } = require("node:fs");
const film = require("/work/tour-part.json").part === "film";

const levels = { reasoningEfforts: ["low", "medium", "high", "xhigh"], defaultReasoningEffort: "medium" };
const named = (list) => list.map(([id, displayName, more], i) => ({ id, displayName, ...levels, ...(i === 0 ? { isDefault: true } : {}), ...more }));
const MODELS = {
  claude: named([["claude-opus-5-6", "Opus 5.6"], ["claude-fable-5-2", "Fable 5.2"], ["claude-sonnet-5-6", "Sonnet 5.6"], ["claude-haiku-5-5", "Haiku 5.5"], ["claude-opus-5-5", "Opus 5.5"], ["claude-sonnet-5", "Sonnet 5"]]),
  codex: named([["gpt-6.3-astra", "GPT-6.3-Astra"], ["gpt-6.1-sol", "GPT-6.1-Sol"], ["gpt-6.3-mini", "GPT-6.3-Mini"], ["gpt-6-astra", "GPT-6-Astra"]]),
  antigravity: named([["neon", "Gemini Neon 3.5"], ["gemini-flash", "Gemini Flash 3.5"]]),
  cursor: named([["composer-3", "Composer 3"], ["grok-5", "Grok 5"], ["cursor-opus", "Opus 5.6"]]),
  opencode: named(Array.from({ length: 24 }, (_, i) => [`open-${i}`, `Sample model ${String.fromCharCode(65 + i)}`, { isDefault: false }])),
};
const later = Date.now() + 3 * 3_600_000;
const account = (id, name, email, more = {}) => ({ id, provider: "claude", name, label: name, email, enabled: true, signedIn: true, ...more });
const standing = { switching: "automatic", accounts: [account("default", "Personal", "sam@example.com", { preferred: true, limitedUntil: later }), account("work", "Work", "sam@studio.example")] };

module.exports = async ({ web, js, ready, click, key, type, shot, wait, box, win, checkAccessibility }) => {
  const rows = () => js(`[...document.querySelectorAll(".choices .choice")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`);
  const tab = (name) => `.choice-tab[aria-label^="${name}"]`;
  const top = () => js(`Math.round(document.querySelector(".choice-tabs").getBoundingClientRect().top)`);
  const trigger = ".model-trigger";
  await ready(".level-trigger");
  // Every agent has been asked by the second time.
  await click(trigger); await wait(600); await key("Escape");
  if (film) return record();

  await shot("0-composer");
  await click(trigger);
  await shot("1-open");
  assert.deepEqual((await rows()).slice(0, 2), ["Opus 5.6", "Astra 6.3"]);
  const place = await top();
  await checkAccessibility("models", ".choices");
  for (const [n, name] of [[2, "Claude Code"], [3, "Codex"], [4, "OpenCode"]]) {
    await click(tab(name));
    assert.equal(await top(), place, "The logos stay under the pointer");
    await shot(`${n}-${name.toLowerCase().replace(" ", "-")}`);
  }
  await checkAccessibility("one agent's models", ".choices");
  assert.equal(await js(`getComputedStyle(document.querySelector('${tab("Account")}')).visibility`), "hidden", "Another agent doesn't run on it");
  // Pressed again, it goes back.
  await click(tab("OpenCode"));
  assert.deepEqual((await rows()).slice(0, 2), ["Opus 5.6", "Astra 6.3"]);
  await click(tab("Account"));
  await shot("5-accounts");
  await checkAccessibility("accounts", ".choices");
  await key("Left");
  await type("opus hi");
  assert.deepEqual(await rows(), ["Opus 5.6 High", "Opus 5.6 High", "Opus 5.5 High"]);
  await shot("6-search");
  await key("Escape");
  await key("Escape");
  // All by keyboard: the next tab, the second row.
  await click(trigger);
  await key("Right"); await key("Right"); await key("Down"); await key("Enter");
  await wait(200);
  assert.match(await js(`document.querySelector("${trigger}").innerText`), /Sol/);
  await shot("7-picked");
  await click(trigger);
  assert.deepEqual((await rows()).slice(0, 3), ["Opus 5.6", "Astra 6.3", "Sol 6.1"], "Trying one leaves the other where it was");
  await key("Escape");
  win.setSize(380, 720);
  await wait(500);
  await click(trigger);
  await shot("8-narrow");
  await click(tab("Reasoning"));
  await shot("9-narrow-reasoning");
  await checkAccessibility("narrow", ".choices");

  async function record() {
    mkdirSync("/shots/film", { recursive: true });
    await js(`(() => { const e = document.createElement("div"); e.id = "ptr"; e.style.cssText = "position:fixed;z-index:99999;left:0;top:0;pointer-events:none"; e.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 8-6 1.6L9.6 19z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>'; document.body.append(e); })()`);
    let n = 0, at = { x: 640, y: 560 };
    const frame = async () => writeFileSync(`/shots/film/${String(n++).padStart(4, "0")}.jpg`, (await web.capturePage()).toJPEG(92));
    const hold = async (ms) => { for (let t = 0; t < ms; t += 50) await frame(); };
    const go = async (sel) => {
      const to = await box(sel), from = at;
      for (let i = 1; i <= 9; i++) {
        const k = i / 9, e = k * k * (3 - 2 * k);
        at = { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e) };
        web.sendInputEvent({ type: "mouseMove", ...at });
        await js(`document.getElementById("ptr").style.transform = "translate(${at.x - 4}px, ${at.y - 2}px)"`);
        await frame();
      }
    };
    const press = async (sel, ms) => {
      await go(sel);
      web.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 }); web.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
      await hold(ms);
    };
    const row = async (text) => { await js(`document.querySelectorAll("[data-wanted]").forEach((e) => e.removeAttribute("data-wanted")), [...document.querySelectorAll(".choices .choice")].find((e) => e.innerText.startsWith(${JSON.stringify(text)})).setAttribute("data-wanted", "")`); return "[data-wanted]"; };
    await hold(500);
    await press(trigger, 1100);
    await press(await row("Astra"), 1100);
    await press(trigger, 700);
    await press(tab("Claude Code"), 1000);
    await press(tab("Codex"), 800);
    await press(tab("Claude Code"), 600);
    await press(await row("Fable"), 900);
    await press(trigger, 600);
    await press(tab("Account"), 1000);
    await press(await row("Work"), 900);
    await press(trigger, 500);
    for (const letter of "astra high") { await web.insertText(letter); await hold(100); }
    await hold(900);
    await key("Enter");
    await hold(1300);
  }
};

module.exports.setup = (stub) => {
  stub("providers:detect", () => Object.keys(MODELS).map((provider) => ({ provider, installed: true, authenticated: true, version: "1.0.0" })));
  stub("providers:models", (_, { provider }) => ({ models: MODELS[provider] ?? [], modelChangeSupported: true, effortSupported: true }));
  stub("accounts:standing", (_, { provider }) => (provider === "claude" ? standing : { switching: "automatic", accounts: [] }));
};
