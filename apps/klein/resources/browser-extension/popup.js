// The toolbar popup: whether Klein is connected, which chats use this
// browser, and Stop, which reaches Klein as its own Stop all does.

const status = document.getElementById("status");
const note = document.getElementById("note");
const list = document.getElementById("chats");
const stop = document.getElementById("stop");
const retry = document.getElementById("connect");

function render({ connected = false, chats = [], lastError } = {}) {
  const busy = chats.some((chat) => chat.busy);
  status.dataset.on = String(connected);
  status.dataset.busy = String(busy);
  status.textContent = connected ? (busy ? "Working" : "Connected") : "Not connected";
  note.textContent = connected
    ? chats.length
      ? "Agents work in their own tab groups and ask before each new site."
      : "No agent is using this browser. Agents ask before each new site."
    : /not found|forbidden|specified native messaging host/i.test(lastError ?? "")
      ? "To connect this browser, open Settings → Computer use → Your browser in Klein."
      : "Start Klein to let its agents use this browser.";
  list.replaceChildren(
    ...chats.map((chat) => {
      const item = document.createElement("li");
      const title = document.createElement("span");
      title.textContent = chat.title || "Untitled chat";
      item.append(title);
      if (chat.busy) {
        const badge = document.createElement("small");
        badge.textContent = "working";
        item.append(badge);
      }
      return item;
    }),
  );
  stop.hidden = !connected || chats.length === 0;
  retry.hidden = connected;
}

stop.addEventListener("click", () => void chrome.runtime.sendMessage({ type: "stop" }));
retry.addEventListener("click", () => void chrome.runtime.sendMessage({ type: "connect" }));

chrome.storage.session.get("status").then(({ status: value }) => render(value));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.status) render(changes.status.newValue);
});
