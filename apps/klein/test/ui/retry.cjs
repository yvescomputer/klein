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

  // Stop leaves what is queued waiting, and it goes on in order once the user sends something.
  const replies = async () => (await js(`klein.chatHistory(${JSON.stringify(session.chatId)})`)).transcript
    .filter((m) => m.role === "assistant" && m.text.startsWith("echo: ")).map((m) => m.text.slice(6));
  const stopWithQueued = async (...texts) => {
    await send("slow:30000");
    for (const text of texts) {
      await until(() => js(`!document.querySelector(".pearl textarea").value && !document.querySelector(".pearl textarea").disabled`), "an empty box");
      await send(text, "Queue message");
      await until(async () => (await snapshot()).queued?.at(-1)?.text === text, "queued message");
    }
    await until(() => js(`!document.querySelector(".pearl textarea").value`), "an empty box");
    await click('.send-button[aria-label="Stop"]');
    await until(async () => !(await snapshot()).running, "the turn to stop");
    await visible("Queued for after your next message");
    await wait(500);
    const { running, queued } = await snapshot();
    assert.deepEqual([running, queued.map((m) => [m.text, m.held])], [false, texts.map((text) => [text, true])]);
  };
  await stopWithQueued("held one", "held two");
  assert.deepEqual((await replies()).slice(-1), ["continue"]);
  await send("my next message");
  await until(async () => (await ready()) && (await replies()).length === 4, "held messages to follow");
  assert.deepEqual((await replies()).slice(1), ["my next message", "held one", "held two"]);
  await stopWithQueued("later", "sooner");
  await click('.queue-tray button[aria-expanded="false"]', "Queued for after your next message");
  await until(() => js(`document.querySelectorAll('[aria-label="Send this message now"]').length === 2`), "both held messages");
  await js(`document.querySelectorAll('[aria-label="Send this message now"]')[1].click()`);
  await until(async () => (await ready()) && (await replies()).length === 6, "the held message sent now");
  assert.deepEqual((await replies()).slice(-2), ["sooner", "later"]);
  assert.equal(await js('document.querySelectorAll(".queue-row").length'), 0);
};
