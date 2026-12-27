// What Klein has saved: workspace.json with the changes in the journal beside
// it, read with the app's own code (journal.cjs, built by the run scripts),
// and the chats from chats.db.
const { existsSync, readFileSync } = require("node:fs");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const { digest, replay } = require("./journal.cjs");

module.exports = function saved(profile = "/work/profile") {
  const file = readFileSync(profile + "/workspace.json");
  const journal = profile + "/workspace.journal";
  let workspace = JSON.parse(file);
  if (existsSync(journal)) workspace = replay(workspace, digest(file), readFileSync(journal));
  if (!existsSync(profile + "/chats.db")) return workspace;
  const database = new DatabaseSync(profile + "/chats.db", { readOnly: true });
  try {
    const messages = database.prepare("SELECT role, text, more FROM messages WHERE chat = ? ORDER BY place");
    workspace.chats = database.prepare("SELECT id, record FROM chats ORDER BY id").all().map(({ id, record }) => ({
      ...JSON.parse(record),
      transcript: messages.all(id).map(({ role, text, more }) => ({ role, text, ...JSON.parse(more ?? "{}") })),
    }));
  } finally {
    database.close();
  }
  return workspace;
};
