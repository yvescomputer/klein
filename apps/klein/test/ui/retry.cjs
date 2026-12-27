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
};
