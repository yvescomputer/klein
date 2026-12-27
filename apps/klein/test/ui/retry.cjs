// Loaded only by restart.sh retry, inside the disposable test profile.
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");

exports.run = async ({ web, js, visible, session, start }) => {
  async function until(check, description) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await wait(75);
    }
    throw new Error("Timed out waiting for " + description);
  }
  async function click(selector, label) {
    const target = `Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
      .find(e => e.checkVisibility() && !e.disabled${label ? " && e.textContent.trim() === " + JSON.stringify(label) : ""})`;
    await until(() => js(`!!${target}`), label || selector);
    await js(`${target}.click()`);
  }
  async function send(text, action = "Send") {
    await js('document.querySelector(".pearl textarea").focus()');
    await web.insertText(text);
    await click(`button[aria-label="${action}"]`);
    // The box clears once the message is accepted, which would take the next one's words along.
    await until(() => js('document.querySelector(".pearl textarea").value === ""'), "the message to go");
  }
  const snapshot = () => js(start);
  const ready = async () => {
    const current = await snapshot();
    return !current.running && !current.queued?.length && !current.pendingApprovals?.length;
  };
  await send("ask: review");
  await until(async () => (await snapshot()).pendingApprovals?.length === 1, "approval");
  await send("discard-me", "Queue message");
  await until(async () => (await snapshot()).queued?.length === 1, "queued follow-up");
  await click('.queue-tray button[aria-expanded="false"]', "Queued");
  await click('[aria-label="Remove from queue"]');
  await until(async () => !(await snapshot()).queued?.length, "queue removal");
  await click(".permission-actions button", "Deny");
  await visible("permission deny");
  await until(ready, "denied turn to settle");

  // A withdrawn message must never silently become the retry target.
  await send("/retry");
  await click(".dialog-actions button", "Retry");
  await until(async () => (await snapshot()).pendingApprovals?.[0]?.request.title === "review", "fresh approval");
  await click('.send-button[aria-label="Stop"]');
  await until(ready, "Stop to withdraw the approval");
  await send("fail: Simulated failure");
  await click(".notice button", "Retry");
  await click(".dialog-actions button", "Cancel");
  await until(ready, "retry cancellation");
  await send("continue");
  await visible("echo: continue");
  const history = await js(`klein.chatHistory(${JSON.stringify(session.chatId)})`);
  assert.ok(!history.transcript.some(m => m.text.includes("discard-me")));
  assert.equal(history.transcript.filter(m => m.text === "echo: continue").length, 1);
  assert.equal((await snapshot()).sessionId, session.sessionId);

  // A queued message is edited in its row, at its place, beside a draft. It waits when its turn comes.
  await send("ask: hold");
  await until(async () => (await snapshot()).pendingApprovals?.length === 1, "second approval");
  await send("edit-me", "Queue message");
  await send("after-it", "Queue message");
  await until(async () => (await snapshot()).queued?.length === 2, "two queued messages");
  await js('document.querySelector(".pearl textarea").focus()');
  await web.insertText("my draft");
  await click('.queue-tray button[aria-expanded="false"]', "Queued");
  await click('[aria-label="Edit queued message"]');
  await until(() => js('document.activeElement.matches(".message-editor textarea")'), "the row to open");
  await click(".permission-actions button", "Deny");
  await until(async () => !(await snapshot()).pendingApprovals?.length, "the turn before it to end");
  await wait(600);
  assert.deepEqual((await snapshot()).queued.map((m) => m.text), ["edit-me", "after-it"]);
  await web.insertText(", edited");
  for (const type of ["keyDown", "char", "keyUp"]) web.sendInputEvent({ type, keyCode: "Enter" });
  await visible("echo: after-it");
  await until(ready, "the edited queue to finish");
  assert.equal(await js('document.querySelector(".pearl textarea").value'), "my draft");
  assert.equal(await js('document.activeElement === document.querySelector(".pearl textarea")'), true);
  const edited = await js(`klein.chatHistory(${JSON.stringify(session.chatId)})`);
  assert.deepEqual(edited.transcript.map((m) => m.text).filter((text) => /edit-me|after-it/.test(text)),
    ["edit-me, edited", "echo: edit-me, edited", "after-it", "echo: after-it"]);

  // Its file and quote go to the agent with the new words.
  const id = JSON.stringify(session.sessionId);
  await js(`klein.prompt(${id}, { text: "slow:900", attachments: [] })`);
  assert.equal(await js(`(async () => {
    const file = await klein.stageAttachment({ sessionId: ${id} }, { name: "notes.txt", mimeType: "text/plain", data: new TextEncoder().encode("hi").buffer });
    await klein.prompt(${id}, { text: "with-file", attachments: [file], turnId: "queued-file" });
    if (!await klein.holdQueued(${id}, "queued-file", true)) return "not held";
    return klein.replaceQueued(${id}, "queued-file", { text: "> quoted\\n\\nnew words", shown: "new words", references: ["quoted"], attachments: [file] });
  })()`), true);
  await until(async () => (await js(`klein.chatHistory(${JSON.stringify(session.chatId)})`)).transcript.at(-1).text.includes("new words /"), "the message with a file");
  const [asked, reply] = (await js(`klein.chatHistory(${JSON.stringify(session.chatId)})`)).transcript.slice(-2);
  assert.deepEqual([asked.text, asked.references, asked.attachments.map((file) => file.name)], ["new words", ["quoted"], ["notes.txt"]]);
  assert.equal(reply.text, `echo: > quoted\n\nnew words ${asked.attachments[0].path}`);
};
