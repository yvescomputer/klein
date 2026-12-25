// Loaded by restart.sh handoff in the private window and its workspace owner.
const assert = require("node:assert/strict");
const { appendFileSync, readFileSync } = require("node:fs");
const { setTimeout: wait } = require("node:timers/promises");

// Pi handles the old thread. Capture the new agent's real input separately
// from its answer so the test can detect a leak into chat history.
exports.install = async () => {
  const { BaseSession, getAdapter, registerAdapter } = await import("@klein-kit/core");
  const { capabilities } = await getAdapter("pi");
  class Codex extends BaseSession {
    constructor(options) {
      super("codex", capabilities, options);
      this.emit({ type: "session.started", nativeSessionId: "codex-native", model: options.model ?? "codex-default" });
    }
    async listModels() {
      return [
        { id: "codex-default", displayName: "Test Codex", isDefault: true },
        { id: "broken", displayName: "Unavailable model" },
      ];
    }
    async sendNative(input) {
      const { resume, model } = this.options;
      appendFileSync("/work/received", JSON.stringify({ sessionId: this.id, input, resume, model }) + "\n");
      if (input === "Next question") this.emit({ type: "mode.changed", mode: "read-only" });
      this.emit({ type: "message.completed", text: input === "Next question" ? "Second response" : "First response" });
      this.completeTurn();
    }
    async closeNative() {}
  }
  registerAdapter("codex", async () => ({
    id: "codex", capabilities,
    detect: async () => ({ provider: "codex", installed: true }),
    createSession: async options => {
      if (options.model === "broken") throw new Error("Simulated startup failure");
      return new Codex(options);
    },
  }));
};

exports.run = async ({ web, js, visible, session, start }) => {
  async function until(check, description) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await wait(75);
    }
    throw new Error("Missing " + description + " in " + await js("document.body.innerText.slice(0,600)"));
  }
  const find = selector => `document.querySelector(${JSON.stringify(selector)})`;
  async function click(selector) {
    await until(() => js(`!!${find(selector)}`), selector);
    await js(`${find(selector)}.click()`);
  }
  async function chooseAgent(name) {
    await click(".model-trigger");
    // An agent's models open beside its name; pressing the name again picks the first one.
    const option = `Array.from(document.querySelectorAll('.choices [role="option"]:not([aria-disabled="true"])'))
      .find(row => row.querySelector(".choice-name").textContent === ${JSON.stringify(name)})`;
    await until(() => js(`!!${option}`), name + " option");
    await js(`${option}.click()`);
    const beside = 'document.querySelectorAll(\'.choices [role="listbox"]\')[1]?.querySelector(\'[role="option"]\')';
    for (let i = 0; i < 10 && await js('!!document.querySelector(".choices")'); i++) {
      await js(`${beside}?.click()`);
      await wait(100);
    }
    await visible("Hands over on send");
    await until(() => js(`document.querySelector(".model-trigger").title.includes(${JSON.stringify(name)})`), name + " selected");
  }
  /** The models are beside their agent's name. */
  async function pickModel(name, pinFirst = false) {
    const row = text => `Array.from(document.querySelectorAll('.choices [role="option"]')).find(row => row.textContent.startsWith(${JSON.stringify(text)}))`;
    await until(() => js(`!!${row("Codex")}`), "Codex in the menu");
    await js(`${row("Codex")}.click()`);
    const option = row(name);
    await until(() => js(`!!${option}`), name);
    if (pinFirst) {
      await js(`${option}.querySelector(".choice-pin").click()`);
      // Pinned, it leads the list and the menu is still open.
      await until(() => js(`document.querySelector('.choices [role="option"]').id.includes("pinned:codex:")`), name + " pinned");
      await until(async () => (await js("klein.bootstrap()")).settings.pinnedModels.length === 1, "the pin saved");
    }
    await js(`${option}.click()`);
  }
  const { sessionId, chatId, projectId, connectionId } = session;
  const id = JSON.stringify(sessionId);
  const request = { chatId, projectId, connectionId, provider: "codex", handoff: { sessionId, hasAttachments: false } };

  // Neither a pending approval nor a failed launch can sacrifice the live agent.
  await js(`klein.setModel(${id}, "fake-2")`);
  await js(`klein.prompt(${id}, {text: "ask: keep-this-thread", attachments: []})`);
  await visible("keep-this-thread");
  const busy = await js(`klein.startSession(${JSON.stringify(request)}).then(() => null, error => error.message)`);
  assert.match(busy, /finish its work/);
  assert.equal((await js(start)).sessionId, sessionId);
  await js(`klein.respondPermission(${id}, "perm-1", {behavior: "allow"})`);
  await visible("permission allow");

  const send = '.send-button[aria-label="Send"]:enabled';
  await js('document.querySelector(".pearl textarea").focus()');
  await web.insertText("Continue here");
  await chooseAgent("Codex");
  await click('[aria-label="Cancel context handoff"]');
  await until(() => js('document.querySelector(".model-trigger").title.includes("Pi")'), "Pi restored");
  assert.equal(await js('document.querySelector(".pearl textarea").value'), "Continue here");
  assert.equal((await js(start)).sessionId, sessionId);
  await chooseAgent("Codex");
  assert.equal((await js(start)).sessionId, sessionId);
  await click(".model-trigger");
  await pickModel("Unavailable model");
  await click(send);
  await visible("Simulated startup failure");
  assert.equal(await js('document.querySelector(".pearl textarea").value'), "Continue here");
  assert.equal((await js(start)).sessionId, sessionId);
  await click(".model-trigger");
  await pickModel("Test Codex", true);
  await click(send);
  await visible("First response");
  const next = await js(start);
  assert.equal(next.provider, "codex");
  assert.equal(next.chatId, chatId);
  assert.notEqual(next.sessionId, sessionId);
  assert.equal(await js('document.querySelectorAll(".thread .context-handoff").length'), 1);
  assert.equal(await js('document.querySelectorAll(".context-handoff-next").length'), 0);

  await js('document.querySelector(".pearl textarea").focus()');
  await web.insertText("Next question");
  await click(send);
  await visible("Second response");
  const inputs = readFileSync("/work/received", "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(inputs.length, 2);
  const [first, second] = inputs;
  assert.equal(first.sessionId, next.sessionId);
  assert.equal(first.resume, undefined);
  assert.equal(first.model, "codex-default");
  assert.match(first.input, /User: Hello[\s\S]*Assistant: Welcome back[\s\S]*permission allow[\s\S]*Continue here$/);
  assert.equal(second.sessionId, next.sessionId);
  assert.equal(second.input, "Next question");

  const saved = () => JSON.parse(readFileSync("/work/profile/workspace.json", "utf8")).chats;
  await until(() => saved()[0].transcript.at(-1)?.text === "Second response", "saved replies");
  const chats = saved();
  assert.equal(chats.length, 1);
  assert.equal(chats[0].id, chatId);
  assert.equal(chats[0].provider, "codex");
  assert.equal(chats[0].nativeSessionId, "codex-native");
  assert.equal(chats[0].forkContext, undefined);
  assert.deepEqual(chats[0].transcript.map(message => message.text), [
    "Hello", "Welcome back", "ask: keep-this-thread", "permission allow",
    "Continue here", "First response", "Next question", "Second response",
  ]);
  const history = () => js(`klein.chatHistory(${JSON.stringify(chatId)})`);
  await until(async () => (await history()).timeline?.some(item => item.text === "Second response"), "saved timeline");
  const { timeline } = await history();
  assert.deepEqual(timeline.flatMap(item => item.handoff ?? []), [{ from: "pi", to: "codex" }]);
  assert.doesNotMatch(JSON.stringify([chats, timeline]), /Context handoff from the previous provider/);

  // Switching back also creates a fresh session. The Pi fixture echoes its input.
  await chooseAgent("Pi");
  await js('document.querySelector(".pearl textarea").focus()');
  await web.insertText("Back to Pi");
  await click(send);
  await until(async () => {
    const last = (await history()).transcript.at(-1);
    return last?.role === "assistant" && last.text.endsWith("Back to Pi");
  }, "return to Pi");
  const back = await js(start);
  assert.equal(back.provider, "pi");
  assert.equal(back.chatId, chatId);
  assert.equal(back.mode, "read-only");
  assert.notEqual(back.sessionId, sessionId);
  assert.match(back.transcript.at(-1).text, /User: Hello[\s\S]*First response[\s\S]*Second response/);
  assert.equal(await js('document.querySelectorAll(".thread .context-handoff").length'), 2);
  console.log("Kept the thread and draft, switched both ways, passed history once per handoff");
};
