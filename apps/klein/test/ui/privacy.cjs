// Runs only in the private network and user namespaces created by privacy.sh.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:https");
const { setTimeout: sleep } = require("node:timers/promises");

const scenario = process.argv[2];
const profile = "/work/profile";
const canary = "PRIVATE_SYNTHETIC_MARKER";
const workspace = {
  version: 2, projects: [], chats: [], layout: { tabs: [] },
  settings: {
    generatedTitles: false, notifications: false, onboarded: scenario !== "first",
    telemetryEnabled: scenario !== "disabled",
  },
};
if (scenario !== "first") {
  workspace.projects.push({ id: "test", name: canary, path: "/work", createdAt: 1, updatedAt: 1 });
  workspace.chats.push({
    id: "40af1cb3-5a0c-4d9a-84fb-465d65f21181", projectId: "test", connectionId: "local",
    provider: "pi", mode: "ask", title: canary, createdAt: 1, updatedAt: 1,
    transcript: [{ role: "user", text: canary }],
  });
}
writeFileSync(profile + "/workspace.json", JSON.stringify(workspace));
if (scenario === "restored") writeFileSync(profile + "/analytics-preference", "off");

let connections = 0;
const received = [];
const tls = { key: readFileSync("key"), cert: readFileSync("cert") };
const server = createServer(tls, async (req, res) => {
  let data = "";
  for await (const chunk of req) data += chunk;
  assert.ok(!JSON.stringify([req.url, req.headers, data]).includes(canary), "Unexpected content in request");
  assert.equal(req.headers.host, "ph.yves.computer");
  assert.equal(req.method, "POST");
  const body = JSON.parse(data);
  if (req.url === "/flags/?v=2") received.push("flags");
  else {
    assert.ok(req.url === "/i/v0/e/" && body.event === "app_opened");
    assert.equal(body.properties.$geoip_disable, true);
    assert.equal(body.properties.$ip, null);
    assert.equal(body.properties.analytics_user_id, body.distinct_id);
    if (body.properties.device_country !== undefined) assert.match(body.properties.device_country, /^[A-Z]{2}$/);
    received.push("opened");
  }
  res.end(JSON.stringify({ flags: {} }));
});
server.on("connection", () => connections++);
server.listen(443, "127.0.0.1", async () => {
  const env = { ...process.env };
  if (scenario === "internal") env.KLEIN_INTERNAL = "1";
  if (scenario === "override") env.DO_NOT_TRACK = "1";
  const child = spawn("/app/klein", [
    "--no-sandbox", "--disable-gpu", "--log-level=3", "--user-data-dir=" + profile,
  ], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", chunk => { log += chunk; });
  child.stderr.on("data", chunk => { log += chunk; });
  for (let i = 0; i < 80 && !existsSync(profile + "/cli-defaults.json"); i++) await sleep(100);
  await sleep(3500);
  assert.ok(!log.includes(canary), "Unexpected content in process logs");
  assert.ok(child.exitCode === null && child.signalCode === null, "Klein exited early");
  assert.ok(existsSync(profile + "/cli-defaults.json") && existsSync(profile + "/session-host"), "Profile not initialized");
  if (scenario === "enabled") assert.deepEqual(received.sort(), ["flags", "opened"]);
  else assert.equal(connections, 0);
  console.log(scenario, connections, "connections,", received.length, "requests");
  process.exit(0);
});
