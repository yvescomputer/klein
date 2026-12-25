// Replies to a passage: select, comment, and the two are one pill in the message, in either editor.
//   PROFILE_PATCH='{"composerVimMode":true}' test/ui/studio/run.sh test/ui/studio/passages.cjs <out-dir>
// The screenshots hold whatever chat the snapshot opens with: keep them local.
const assert = require("node:assert/strict");
const sent = [];
module.exports = async ({ web, js, ready, click, key, type, shot, wait, errors, stub, checkAccessibility, failures }) => {
  stub("session:prompt", (_, { input }) => { sent.push(input); return { turnId: input.turnId }; });
  const field = ".composer-shell :is(textarea, .cm-content)";
  const seen = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.checkVisibility({ visibilityProperty: true }))`;
  const vim = await js(`!!${seen(".composer-shell .cm-content")}`);
  const text = async () => (await js(vim ? `[...${seen(".cm-content")}.querySelectorAll(".cm-line")].map((l) => (l.querySelector(".cm-placeholder") ? "" : l.textContent)).join("\\n")` : `${seen(field)}.value`)).replaceAll("\u00a0", " ");
  const pills = () => js(`[...document.querySelectorAll(".composer-shell .mention-passage")].filter((e) => e.checkVisibility()).length`);
  const marked = () => js(`CSS.highlights.get("klein-annotation")?.size ?? 0`);
  const insert = async () => { await js(`${seen(field)}.focus()`); if (vim && !(await js(`/Insert/.test(document.querySelector(".composer-vim-mode")?.textContent)`))) await key("i"); };
  const undo = async () => { if (vim) { await key("Escape"); await key("u"); await key("a"); } else await key("z", ["control"]); };
  /** Selects some words of a reply on screen, as a drag would. */
  const select = (nth, from, to) => js(`(() => {
    const said = [...document.querySelectorAll(".msg-assistant .markdown p")].filter((e) => { const r = e.getBoundingClientRect(); return e.checkVisibility() && r.top > 90 && r.bottom < innerHeight - 190 && e.firstChild?.nodeType === 3 && e.firstChild.length > 50; });
    const p = said.at(${nth}), range = document.createRange();
    range.setStart(p.firstChild, ${from}); range.setEnd(p.firstChild, ${to});
    getSelection().removeAllRanges(); getSelection().addRange(range);
    p.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return range.toString().trim();
  })()`);
  for (let i = 0; i < 20 && !(await js(`[...document.querySelectorAll(".msg-assistant .markdown p")].filter((e) => { const r = e.getBoundingClientRect(); return e.checkVisibility() && r.top > 90 && r.bottom < innerHeight - 190 && e.firstChild?.nodeType === 3 && e.firstChild.length > 50; }).length >= 1`)); i++) {
    web.sendInputEvent({ type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 160, canScroll: true });
    await wait(120);
  }

  await insert();
  await type("Please change ");
  const one = await select(-1, 0, 32);
  await ready(".annotate-offer");
  await shot("1-offer");
  await click(".annotate-offer");
  await type("shorter, please");
  await shot("2-comment");
  await key("Enter");
  assert.match(await text(), /^Please change “.+” → shorter, please $/);
  assert.equal(await marked(), 1);
  assert.ok(await js(`document.activeElement === ${seen(field)}`), "Typing goes on in the prompt");
  if (vim) await insert();
  await type("and keep ");
  const two = await select(-1, 34, 48);
  await click(".annotate-offer");
  await click(".composer-shell .pearl-leading");
  await insert();
  assert.equal(await pills(), 2, "Clicking away keeps the passage");
  assert.equal(await marked(), 2);
  await key("Escape");
  await wait(200);
  await shot("3-two-pills");
  if (!vim) assert.ok(await js(`(() => { const f = ${seen(field)}, m = ${seen(".composer-mirror")}; return m.textContent.slice(0, -1) === f.value && m.scrollHeight <= f.scrollHeight + 1; })()`), "The pills lie where the text is");

  // Backspace takes a pill whole, and undo brings it back.
  await insert();
  const whole = await text();
  await js(vim ? "0" : `(() => { const f = ${seen(field)}; f.setSelectionRange(f.value.length, f.value.length); })()`);
  if (vim) { await key("Escape"); await key("A", ["shift"]); await insert(); }
  await key("Backspace");
  await key("Backspace");
  assert.equal(await pills(), 1);
  assert.equal(await marked(), 1);
  await undo();
  if ((await pills()) < 2) await undo();
  assert.equal(await pills(), 2);
  assert.equal(await marked(), 2, "Undo marks the passage again");

  // A pill opens to the whole passage and its comment.
  await click(".composer-shell .pearl");
  const press = () => js(`(() => { const r = ${seen(".composer-shell .mention-passage")}.getClientRects()[0]; return { x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2) }; })()`);
  const at = await press();
  for (const kind of ["mouseMove", "mouseDown", "mouseUp"]) web.sendInputEvent({ type: kind, ...at, button: "left", clickCount: 1 });
  await ready(".passage-editor");
  assert.equal(await js(`document.querySelector(".passage-editor-text").textContent`), one);
  await checkAccessibility("passage editor", ".passage-editor");
  await js(`document.querySelector(".passage-editor input").select()`);
  await type("much shorter");
  await shot("4-editor");
  await key("Enter");
  await wait(150);
  assert.match(await text(), /→ much shorter /);
  assert.equal(await js(`!!document.querySelector(".passage-editor")`), false);
  assert.equal(await marked(), 2);

  // A whole reply sits over the text.
  await js(`${seen('.message-row[data-role="assistant"] [aria-label="Reply to message"]') .replace("checkVisibility({ visibilityProperty: true })", "isConnected")}.click()`);
  await ready(".composer-reply");
  await shot("5-reply");
  await click(".composer-reply-open");
  await shot("6-reply-open");
  await checkAccessibility("composer reply", ".composer-context-stack");
  await click(".composer-reply .composer-context-remove");

  if (vim) { await insert(); }
  else await js(`${seen(field)}.focus()`);
  await key("Enter");
  await wait(700);
  assert.equal(sent.length, 1, "Sent once");
  console.log("agent reads:", sent[0].text.length, "characters");
  assert.ok(sent[0].text.startsWith(`Please change <quote>${one}</quote> much shorter and keep <quote>${two}</quote>`), "The agent reads each passage where it is");
  assert.equal(await text().then((t) => t.trim()), "");
  assert.equal(await marked(), 0, "Nothing stays marked");
  assert.equal(await js(`[...document.querySelectorAll(".msg-user .mention-passage")].filter((e) => e.checkVisibility()).length >= 2`), true);
  await shot("7-sent");
  // Up brings the prompt back, its passages too.
  await insert();
  await key("Up");
  await wait(200);
  assert.equal(await pills(), 2, "A recalled prompt has its passages");
  if (failures?.length) throw new Error(failures.join("\n"));
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("passages work in", vim ? "Vim mode" : "the plain field");
};
