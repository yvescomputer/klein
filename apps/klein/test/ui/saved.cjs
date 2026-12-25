// What Klein has saved: workspace.json with the changes in the journal beside
// it, read with the app's own code (journal.cjs, built by the run scripts).
const { existsSync, readFileSync } = require("node:fs");
const { digest, replay } = require("./journal.cjs");

module.exports = function saved(profile = "/work/profile") {
  const file = readFileSync(profile + "/workspace.json");
  const journal = profile + "/workspace.journal";
  const workspace = JSON.parse(file);
  return existsSync(journal) ? replay(workspace, digest(file), readFileSync(journal)) : workspace;
};
